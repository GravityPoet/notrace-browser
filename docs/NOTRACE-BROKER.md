# NoTrace Broker

`notrace-broker` is the headless refresh authority for one Codex/ChatGPT OAuth
grant. It keeps the rotating `refresh_token` encrypted at rest and only returns
metadata or an access-only projection to consumers.

The browser is still used for the first authorization or a reauthorization.
The Broker does not run Chromium, Codex, or a model process.

## Storage and startup

The service requires these environment variables:

```text
NOTRACE_BROKER_ROOT=/var/lib/notrace-broker
NOTRACE_BROKER_KEY=<64 hex characters>
NOTRACE_BROKER_ADMIN_KEY=<random service key>
NOTRACE_BROKER_CPA_KEY=<different random service key>
NOTRACE_BROKER_COCKPIT_KEY=<different random service key>
NOTRACE_BROKER_CPA_AUTH_DIR=/opt/cliproxyapi/auths
NOTRACE_BROKER_CYCLE_SECONDS=900
```

Generate keys outside the repository and place the environment file with mode
`0600`. The account directory is created with mode `0700`; grant files contain
AES-GCM ciphertext and are written atomically.
The cycle interval accepts 15–86400 seconds; invalid or missing values fall
back to 60 seconds.

The server defaults to `127.0.0.1:18455`. A remote NoTrace management client
must use an HTTPS reverse proxy or a private WireGuard/Tailscale path. Do not
expose the plain HTTP listener to the public internet.

Grant metadata preserves `chatgpt_subscription_active_start` and
`chatgpt_subscription_active_until` when the authorization claims provide them.
The start field is the current subscription cycle's billing date; it is replaced
when a later authorization or renewal reports a new cycle. Older grants may
have no start field and remain compatible. Picker shows two separate badges:
the next billing date in green and the countdown in purple. The countdown does not
decide whether Plus access is active or whether a grace period exists.

### Official Codex reset credits

Picker provides **使用重置卡** beside the available reset count. The action
requires an explicit account-specific confirmation; opening the panel or
reading usage never consumes a card. Zero or unknown availability disables
new redemptions. An uncertain previous redemption remains retryable.

The desktop sends `POST /v1/admin/accounts/<key>/quota-reset` with
`redeem_request_id` and the expected `account_id`. Broker calls the official
`https://chatgpt.com/backend-api/wham/rate-limit-reset-credits/consume` endpoint
with the current access token and `ChatGPT-Account-Id`, without rotating tokens
or syncing consumer files. Omitting `credit_id` lets the official service pick
the next available reset credit. Picker follows the native manual UI semantics;
the agent tool's separate 90%-usage gate is not applied to manual button use.

Broker persists the attempt under the existing account lock before sending.
Uncertain retries reuse its original ID across app or Broker restarts, and
terminal results are cached for duplicate requests. The four official results
are `reset`, `already_redeemed`, `nothing_to_reset`, and `no_credit`. Picker
reads official usage again after a terminal response, and never reports a failed
usage read as a failed redemption or automatically spends another card.

Implementation evidence: the installed `/Applications/ChatGPT.app` version
`26.1103.60933` (bundle `com.openai.codex`) contains the manual confirmation and
same-ID retry flow. Its `app.asar` SHA-256 was
`a77588b2dcfa9b394d722dd8c2c8b13d3a09bacd49c839cc715245742dba6048`.
REA 6.8.0 inventory and selected JavaScript analysis were used alongside direct
inspection of the shipped modules; the static graph is partial and this does
not claim a real card was consumed during verification.

### macOS tunnel recovery

Install or upgrade the existing local tunnel with
`python3 packaging/install-broker-tunnel.py --host <primary-ssh-alias> --host
<fallback-ssh-alias>` from the repository root. Repeat `--host` for each
private SSH alias in preference order. The aliases remain in the private
LaunchAgent plist; the public checkout contains no host or credentials. Later
canonical Picker installs upgrade an already configured tunnel using that saved
list.

The Chinese-named `后台统一授权续期隧道.sh` supervises its own SSH child. Each
connection/handshake is limited to 15 seconds with one attempt. SSH heartbeats
remain 30 seconds / 3 misses. The supervisor checks the complete forwarding
path at `http://127.0.0.1:18555/healthz` every 15 seconds, with a 3-second HTTP
deadline, bypassing proxy environment variables and requiring JSON `ok: true`
and `api_version: 1`. After 3 consecutive failures it terminates only its own
child, waits for it, and immediately tries the next configured SSH alias. Only
after every alias fails does it use 5/10/20/40/60-second backoff. Successful
health checks reset both the failover round and the backoff. A healthy fallback
stays connected; if it fails later, the next alias is tried before any backoff.
It does not refresh OAuth or write CPA files.
The listener is restricted to IPv4 loopback. No additional scheduled job or
third-party tunnel package is installed.

The Picker deduplicates metadata reads, limits each HTTP read to 5 seconds,
polls every 5 seconds while disconnected (30 seconds while connected), and
immediately rechecks on window focus, visibility restoration or network-online
events. It retains the last snapshot, displays automatic reconnection and an
immediate retry action, and reenables authorization after connection recovery.
It never queues or automatically retries an authorization or token rotation.

The installer verifies backups, writes atomically, checks the actual launchctl
program/arguments and Broker health, and restores the previous files/job on
failure. It waits for the old launchd job to disappear before reloading, and
allows 60 seconds per configured alias for startup health verification. It
retains the newest two valid backups under the local
`Recovery/BrokerTunnel` directory. Restore one with
`python3 packaging/install-broker-tunnel.py --rollback <verified-backup-dir>`.
`python3 packaging/test_broker_tunnel.py -v` exercises a live but unusable child,
bidirectional failover, recovery after all aliases fail, bounded retries,
shutdown isolation, the real HTTP deadline and backup retention
using isolated fixtures with verified Trash recovery receipts.

Build the Cargo package `cloak-broker` to produce the `notrace-broker` binary.
The current Ubuntu VPS uses glibc 2.35; use a compatible build base such as the
cached `rust:1.94.0-bullseye`, not the moving `rust:latest` base. Before replacing
the service, run the candidate's `--version` on the VPS itself. Back up the old
binary, replace atomically, and roll back the binary if `/healthz` fails. Do not
restore an old credential snapshot as part of a binary rollback.

## API roles

The admin key can list metadata, import an initial grant, and request a due or
forced refresh. Consumer keys can fetch an access-only Codex credential:

```text
GET /v1/consumers/cpa/accounts/<account>/credential
GET /v1/consumers/cockpit/accounts/<account>/credential
```

These projections intentionally contain an empty `refresh_token` and identify
`refresh_owner: notrace_broker`. An explicit CPA pause also closes the CPA
credential read for this account, without affecting Cockpit or Broker renewal.

The Picker also provides JSON exchange for a Broker-owned account. It can
write files in Cockpit Tools, official `auth.json`, CPA, and Sub2API-compatible
shapes. The clear-`refresh_token` checkbox is unchecked whenever the export
dialog opens, so the export preserves the real `refresh_token` by default.
Checking it creates an access-only export. Files that preserve the token are
local mode `0600` and must be treated as a second refresh-capable credential;
the dialog explains the effect before saving. The format marker identifies `notrace_broker`
ownership where the consumer supports it.

### One-click official Cockpit import (macOS)

**导入 Cockpit** reads the current Broker access-only projection without
forcing a Broker refresh. It refuses expired credentials, unexpected refresh
tokens, and mismatched account or generation metadata. It does not enable or
disable CPA synchronization, and it does not rotate the Broker grant.

The Picker opens `/Applications/Cockpit Tools.app` with the official
`cockpit-tools://import?provider=codex&import_url=...&auto_import=true` protocol.
It requests background/hidden launch (`open -g -j`). Cockpit 1.3.68 itself
forcibly activates its main window, so a brief foreground flash remains possible.
After the handoff (including a failed or timed-out handoff), the Picker uses
`NSRunningApplication.hide()` once on the Picker's main event thread, restoring the former application only if
Cockpit is still active. It never runs a repeated focus watcher or activates
the Picker over an unrelated foreground app. An already-hidden app is a no-op.
The native result reports accepted dispatch, not synchronous hide completion
(AppKit's time-varying properties are run-loop cached). An unconfirmed window
request is shown separately from delivery; it never triggers another import.
If a hide request is refused while the cached state still says visible, the
Picker performs at most three later read-only main-loop observations. An
already-hidden result is accepted; otherwise the specific window failure is
shown without changing the successful credential delivery result.
The JSON bundle stays in memory and is served once from `127.0.0.1` on a random
port and a 192-bit random path, for at most 15 seconds. Broker reads and the
Cockpit handoff share this total deadline, so a failed import cannot leave the
Picker waiting through multiple serial request timeouts. Invalid paths, browser
origins, unexpected Host headers and non-GET requests cannot consume it. No
temporary credential file, raw-token URL, clipboard copy, private Cockpit
database edit or Broker consumer acknowledgement is used.

Cockpit Tools 1.3.68 (official source `af5e90bc12151945e0f9c2058f849471c4ed529a`)
supports this protocol and automatically reads imported account quota once
after saving the account.
It receives `access_token` and identity metadata, with `refresh_token` empty;
Broker remains the renewal owner. Later Broker renewals are not automatically
pushed to Cockpit: click the action again to replace its access-only copy.
NoTrace shows **已接收 · 保存待确认** for the delivered generation, not final
success. The official protocol has no save/quota completion callback; these
results remain in Cockpit's own import dialog, which the user can open manually.
The delivery indicator expires when the Broker endpoint or generation changes,
or when the panel is reopened. It does not acknowledge a Broker consumer sync.
A timeout or ambiguous handoff failure must not be retried automatically.

For the original CPA upload endpoint, select the CPA format: one JSON metadata
object per account, with `access_token` at the top level. Cockpit's array export
and official Codex's nested `tokens` shape are different formats. Multi-account
input cannot be saved as one CPA auth file; export each account separately.

JSON import defaults to **导入并纳管**. A complete credential must include
`access_token`, `id_token`, and `refresh_token`. Email and account identity are
also extracted from the JWT claims so official `auth.json` files can be matched
to an existing NoTrace account, including an account in the recycle bin. For a
multi-account file, select one account to import at a time. Account identity and
Broker connectivity are checked before freezing local refresh; the operation
lock remains held through the handoff. Tokens are sent directly to Broker for
encrypted storage and are never returned to the frontend or copied into the
local OAuth cache. Import closes the dialog and locates the managed account.
Account details show the registered Broker owner and route all authorization
actions to unified renewal; an absent or expired local cache is not presented
as the current Broker grant's authorization state.
An uncertain reply keeps local refresh frozen and permits an idempotent retry
of the same file. Import does not test or rotate the refresh token; use
“立即刷新” to check provider acceptance separately.

**仅转换文件** retains the existing format-conversion flow. It preserves an
input `refresh_token` by default; checking the clear option creates an
access-only copy. Only this mode has the clearing option and a save dialog.
Conversion never writes to Broker, CPA, or Cockpit. Importing into Broker also
leaves consumer credentials untouched until explicit synchronization.

`POST /v1/admin/accounts/<account>/grant` is the one-time handoff from a local
NoTrace account. The `cloak auth broker-push` command sends the protected local
grant and then marks the local copy as Broker-owned, preventing the Mac-side
NoTrace scheduler from rotating the same lineage.

If a refresh request has an ambiguous transport failure after the request may
have reached OpenAI, the Broker journals the in-flight state and stops retrying
the old refresh token. An operator must reauthorize that account or recover the
pending result; this is deliberate protection against `refresh_token_reused`.

The Broker stores renewal counters alongside the encrypted grant. `refresh_count`
counts successful OAuth renewals, and `automatic_refresh_count` counts the subset
triggered by due checks. A forced refresh from “立即刷新” counts toward the total
but not the automatic subset. First authorization, reauthorization, failed
requests, status checks and CPA synchronization do not increment either counter.
Reauthorization preserves the totals, and journal recovery promotes the saved
counts without adding them twice. Legacy grants start at zero; earlier history
is not inferred from `generation`. The Picker labels the counts as accumulated
since statistics were enabled.

### Read-only Codex quota

The Picker's **读取额度** action calls the Broker admin endpoint
`GET /v1/admin/accounts/<account>/quota`. It uses the current access token to
query ChatGPT's usage service and never calls `POST /refresh`, persists a token,
or writes a CPA projection. The response contains the primary five-hour window,
the secondary weekly window, each reset time, and the active banked reset count
when the upstream returns either `available_count` or a `credits[]` detail list.
Expired, redeemed, or consumed detail entries are not counted. If neither form
is returned, the UI says **上游未提供**; Broker refresh counts are never shown as
quota reset counts.

The read is deliberately on demand for the all-account list and bounded to the
currently selected workbench account. A 401/403 or malformed upstream response
is surfaced as an unavailable quota read and does not change the grant's
reauthorization state.

## Current migration boundary

CPA synchronization is opt-in per account and refuses to overwrite an existing
unmanaged auth file. Cockpit still requires its external-managed account mode
before it can consume these projections safely; the Broker does not modify
Cockpit's account database automatically.

Each new authorization, including a file import, pauses that account's CPA synchronization in
the same locked write that saves the grant. Unlike clicking **暂停 CPA 同步**,
reauthorization alone leaves an existing CPA file untouched pending explicit
sync; it also preserves an existing explicit pause. A successful sync enables automatic
projection of later renewals. Failed or pending synchronization offers an
explicit retry instead of showing a pause button solely because the switch
is enabled. An idempotent retry of the same handoff preserves its current
settings, and normal OAuth renewals preserve the enabled sync policy.

The Picker's explicit CPA switch is a two-boundary state change, not only a
Broker scheduler preference. Clicking **暂停 CPA 同步** sets `cpa_enabled=false`
and removes the managed access-only credential from CPA's active directory. A
private `.notrace-recovery/<key-hash>.paused` file retains the last removed
copy; it is not an active JSON credential. The encrypted Broker grant remains
available for an explicit later sync. Clicking **同步到 CPA** is the inverse: it
recreates the current access-only projection with an empty `refresh_token` and
then enables automatic Broker projection. The Broker keeps a marker for an
explicit pause so its scheduler removes a recreated managed file again rather
than re-enabling it. Ordinary token renewals preserve an operator-owned CPA
file and do not silently overwrite it. Picker reports removal only when the
Broker confirms `cpa_projection_removed`; old servers may only disable the file.

For a live CPA v8, set `NOTRACE_BROKER_CPA_MANAGEMENT_KEY_FILE` to a private
file containing only its management key (a systemd `LoadCredential` file is
suitable). The Broker uses the loopback management API on `127.0.0.1:8317`,
without proxies or redirects: it preserves the verified access-only file,
deletes that single filename via CPA, then checks both disk and CPA's filtered
inventory before reporting removal. A filesystem rename alone can leave an
active memory-only entry after rapid toggles. Without management access the
Broker can stop its own sync but does not attest removal from CPA's runtime.

When a local environment must move to a different OAuth identity, Picker always
offers the **切换授权账号** action for an already-authorized environment; it does
not require a failed OAuth attempt to reveal the action. The action calls
`POST /v1/admin/accounts/<key>/reset`. The Broker
archives the encrypted grant and matching access-only CPA projections under
private recovery directories, then the desktop moves its local grant and
policy into its protected recovery directory. This does not close the browser
or clear cookies. When the environment's Chromium is already running, Picker
opens the OAuth page in a tab of that same profile; choose the account in the
OAuth page. If login is cancelled after confirmation, the old grant stays
archived, and the new login can be retried without clearing it again.
The reset refuses a matching CPA file that still contains a `refresh_token`,
including nested CPA token shapes, because that file belongs to an external
refresh authority and requires an explicit operator migration.

An environment without a local or Broker grant binds the identity confirmed
by its first successful OAuth login, not the directory name. For a bound
environment, the provider `account_id` is the stable identity; changing the
provider email does not require a reset, while a different account ID does.
After a successful login (first, repeat, or switch), the environment's display
name updates to the verified authorized email, including when the previous
name was custom. A name already used by another environment is not taken; the
profile ID, storage directory, proxy, notes and browser environment remain
unchanged. CPA synchronization remains explicit.

### CPA file ACL compatibility

CPA's Codex atomic writer creates a root-owned `0600` replacement. This masks
the inherited `notrace-broker` ACL even though the directory ACL is correct,
causing `cpa_sync_error: storage` for previously synchronized accounts.

Deploy `packaging/cpa-broker-acl.py` as the root-owned executable
`/usr/local/libexec/notrace-cpa-acl.py`, and the matching `.service` and
`.path` units under `/etc/systemd/system/`. Create the root-owned `0700`
`/var/lib/notrace-cpa-acl` directory first. Both directories must have root-owned
ancestors; do not place this privileged helper under the Broker-owned `/opt/notrace-broker`.
The Linux-root installer `packaging/install-cpa-broker-acl.sh` performs these
checks, enables the path unit and runs the service once for existing files.
The path unit reacts to CPA directory
changes and survives CPA container upgrades without changing the vendor image.

The helper never reads credential bodies. It changes only ACL xattrs on
root-owned regular `.json` files with a single existing Broker ACL and no
group/other access. It restores read access only, refuses links and other named
principals, and retains at most two ACL-only rollback records. File contents,
owners and Broker sync policies are unchanged. To revoke Broker access, remove
the named ACL instead of only masking it, or stop the path unit.

For rollback, stop and disable `notrace-cpa-acl.path`, then run
`python3 /usr/local/libexec/notrace-cpa-acl.py --rollback` to inspect the
latest snapshot and add `--repair` to apply it. Inodes replaced since the
snapshot are skipped. Validate with the pure Python tests and the isolated
Linux `--linux-fixture` test before deployment; neither test uses real accounts.
