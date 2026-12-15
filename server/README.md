# childpilot-mcp

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](package.json)

An unofficial, **read-only** [Model Context Protocol](https://modelcontextprotocol.io) server for **ChildPilot** parent portals (daycare and preschool), for example `https://<daycare>.childpilot.com/parents`. It gives an AI assistant 12 tools for messages, the daily activity feed, photos, daily summaries, the school calendar, invoices and payments, documents and forms, and the family profile.

> **Unofficial private API.** ChildPilot has no public API or documentation for parents. This server signs in the way the web portal does (Firebase Authentication) and reads the same Cloud Firestore data the portal reads, through the Firestore REST API. ChildPilot can change any of this without notice, which can break the server. It is not affiliated with or endorsed by ChildPilot. Use it only with your own account and keep request volume modest.

**Contents:** [Features](#features) · [Quick start](#quick-start) · [Configuration](#configuration) · [Tools](#tools) · [Tool reference](#tool-reference) · [How it works](#how-it-works) · [Data notes and caveats](#data-notes-and-caveats) · [Troubleshooting](#troubleshooting) · [Security and privacy](#security-and-privacy) · [Development](#development) · [Changelog and license](#changelog-and-license)

## Features

Things you can ask an assistant that has this server connected:

- **Messages:** "Show me the latest messages from the daycare, including the admins-only tab." / "Any admin messages this week?"
- **Daily activity:** "What did the kids do today?" / "When was each child checked in and out on Friday?"
- **Daily summaries:** "Give me a daily summary for each child for the last five days."
- **Photos:** "List the photos posted this month."
- **Calendar:** "What holidays or closures are coming up?" / "Give me the iCal feed link so I can subscribe."
- **Billing:** "What's our balance?" / "List unpaid invoices." / "Show recent payments."
- **Documents and forms:** "Are any required forms still incomplete?" / "List the parent handbook and other resources."
- **Family profile:** "Who is on the authorized pickup list?" / "What is our check-in code?"

Every call returns data for **all** children in the family. There are no child filter parameters; each item is tagged with the children it concerns (see [Server-side child tagging](#server-side-child-tagging)).

## Quick start

**Requirements:** Node.js 22 or newer, and a ChildPilot parent account (email and password).

### 1. Run the server with npx

No clone or build step is needed. Once the package is published, `npx` downloads it from npm and runs it (the process waits for an MCP client on stdin; press Ctrl+C to stop):

```bash
CHILDPILOT_EMAIL=you@example.com CHILDPILOT_PASSWORD=... npx -y childpilot-mcp
```

In normal use you do not start it by hand: your MCP client launches it, with the credentials in the client configuration (see below). Credentials can also go in a `.env` file in the working directory (see `.env.example`). The file is read from the working directory unless `CHILDPILOT_ENV_FILE` is set, and it never overrides variables already in the environment.

To install the `childpilot-mcp` command globally instead, run `npm install -g childpilot-mcp`.

**From source:** if you have a copy of the source tree, run `npm ci && npm run build` in `server/` and start the server with `node dist/index.js` (or point the client at `dist/index.js` instead of `npx`).

### 2. Connect a client

The examples below run the server with `npx -y childpilot-mcp`, so they need no local paths.

#### Claude Desktop: JSON config

Edit `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`; Windows: `%APPDATA%\Claude\`):

```json
{
  "mcpServers": {
    "childpilot": {
      "command": "npx",
      "args": ["-y", "childpilot-mcp"],
      "env": {
        "CHILDPILOT_EMAIL": "you@example.com",
        "CHILDPILOT_PASSWORD": "your-password"
      }
    }
  }
}
```

On Windows, if Claude Desktop cannot find `npx`, use `"command": "cmd"` and `"args": ["/c", "npx", "-y", "childpilot-mcp"]`.

#### Claude Code

```bash
claude mcp add childpilot \
  --env CHILDPILOT_EMAIL=you@example.com \
  --env CHILDPILOT_PASSWORD=your-password \
  -- npx -y childpilot-mcp
```

#### OpenCode

In `opencode.json` (project) or `~/.config/opencode/opencode.json`:

```json
{
  "mcp": {
    "childpilot": {
      "type": "local",
      "command": ["npx", "-y", "childpilot-mcp"],
      "environment": {
        "CHILDPILOT_EMAIL": "you@example.com",
        "CHILDPILOT_PASSWORD": "your-password"
      },
      "enabled": true
    }
  }
}
```

#### Cursor

In `.cursor/mcp.json` (project) or `~/.cursor/mcp.json`, use the same shape as the Claude Desktop JSON config (`mcpServers`).

#### Generic stdio

Any MCP client that launches a local stdio server can run:

```text
command: npx
args:    ["-y", "childpilot-mcp"]
env:     CHILDPILOT_EMAIL, CHILDPILOT_PASSWORD
```

`npx -y childpilot-mcp --help` prints usage and `--version` prints the version.

#### Streamable HTTP (optional)

```bash
npx -y childpilot-mcp --http --port 3334
# listening on http://127.0.0.1:3334/mcp
```

Set the credentials as environment variables in the same shell. The HTTP transport is stateless, accepts `POST /mcp` only, and binds to `127.0.0.1` (localhost only). If `--port` is omitted it uses `PORT`, or 3334. It has no authentication of its own, so do not expose it beyond localhost.

#### Claude Desktop: .mcpb bundle (from source)

A Claude Desktop bundle can be built from the source tree:

```bash
npm run mcpb     # writes mcpb-build/childpilot-mcp-0.1.1.mcpb
```

Open the `.mcpb` file with Claude Desktop (or drag it into Settings, Extensions). Claude Desktop asks for the ChildPilot email and password and stores the password as a sensitive setting.

## Configuration

Credentials come only from environment variables or `.env`. Nothing secret is hardcoded.

| Variable | Default | Description |
| --- | --- | --- |
| `CHILDPILOT_EMAIL` | none | Login email for your ChildPilot parent account. |
| `CHILDPILOT_PASSWORD` | none | Login password. Used only for Firebase `signInWithPassword` when there is no usable cached refresh token. |
| `CHILDPILOT_DAYCARE_ALIAS` | the account's daycare | Daycare alias (the `<alias>` in `<alias>.childpilot.com`). Only needed if your account belongs to several daycares. |
| `CHILDPILOT_TIMEZONE` | `America/Chicago` | Time zone used for `day` fields, daily-summary grouping, and `since`/`until` filters. |
| `CHILDPILOT_CACHE_DIR` | `~/.cache/childpilot-mcp` | Directory for `session.json`, `roster.json` and `login-guard.json`. |
| `CHILDPILOT_TOKEN_FILE` | `session.json` in the cache directory | Token cache path. |
| `CHILDPILOT_NO_TOKEN_CACHE` | unset | Set to `1` to keep tokens in memory only (sign in again on every start). |
| `CHILDPILOT_ROSTER_FILE` | `roster.json` in the cache directory | Roster cache path. |
| `CHILDPILOT_ROSTER_MAX_AGE_HOURS` | `24` | Rebuild the roster after this many hours. |
| `CHILDPILOT_TIMEOUT_MS` | `20000` | Per-request timeout in milliseconds. |
| `CHILDPILOT_FIREBASE_API_KEY` | the portal's public web key | Override if ChildPilot rotates the public Firebase web API key in its JavaScript bundle. |
| `CHILDPILOT_FIREBASE_PROJECT` | `quickkidz-c0638` | Firebase project id used in Firestore paths. |
| `CHILDPILOT_ENV_FILE` | `./.env` in the working directory | Path to the `.env` file to load. |
| `PORT` | `3334` | Port for `--http` when `--port` is not given. |

## Tools

All 12 tools are read-only. Results are minified JSON.

| Tool | Description |
| --- | --- |
| `childpilot_healthcheck` | Sign-in and roster check: daycare, children and status, token cache state, request counters |
| `childpilot_list_messages` | Messages from the Teachers and Admins tab and the Admins Only tab |
| `childpilot_list_activity` | Daily activity feed: check-in/out, meals, naps, potty, incidents, photos, videos |
| `childpilot_list_daily_summaries` | Per-day, per-child summaries built from the activity feed |
| `childpilot_list_photos` | Photo URLs from the activity feed and from messages |
| `childpilot_list_events` | School calendar events, holidays and closures |
| `childpilot_get_ical_feed_url` | The family's iCal subscription URL (contains a secret token) |
| `childpilot_get_billing_summary` | Family balance and open invoice totals |
| `childpilot_list_invoices` | Invoices with amounts, balances, due dates, line items and child |
| `childpilot_list_payments` | Payments with amount, fee, method and confirmation number |
| `childpilot_list_documents` | Documents and forms grouped as required, optional and resources |
| `childpilot_get_family_profile` | Children, guardians, authorized pickups, emergency contacts, check-in code |

## Tool reference

Conventions used below:

- Dates named `date` or `createdDate` are UTC timestamps. Fields named `day`, `dueDay`, `start` and `end` are calendar dates in `CHILDPILOT_TIMEZONE`.
- `children` is a list of `{guid, name}` for the family's children. See [Server-side child tagging](#server-side-child-tagging).
- `view: "brief"` returns one short line per item, with fields separated by ` | `.
- Examples are scrubbed: names, ids, URLs and amounts are placeholders.

### `childpilot_healthcheck`

Checks that sign-in works and reports the daycare, the children on the roster, token cache state and request counters. Signs in or refreshes tokens if needed.

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `refreshRoster` | boolean | no | Re-fetch the family roster instead of using the cache |

Example response:

```json
{"ok":true,"daycare":"Example Daycare","daycareAlias":"exampledaycare","children":[{"name":"Child A","status":"active"},{"name":"Child B","status":"inactive"}],"rosterFetchedAt":"2026-12-14T05:52:57.411Z","token":{"cached":true,"idTokenExpiresAt":"2026-12-14T06:51:49.166Z","idTokenValid":true},"authStats":{"passwordLogins":0,"refreshes":0},"firestoreRequests":0,"credentialsConfigured":true,"timezone":"America/Chicago"}
```

Notes: `authStats` and `firestoreRequests` count since the server process started. A warm healthcheck makes no Firestore requests when the roster cache is fresh.

### `childpilot_list_messages`

Messages for the whole family, newest first, from both portal tabs: `teachers_and_admins` (Teachers and Admins) and `admins_only` (Admins Only).

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `tab` | `all` \| `teachers_and_admins` \| `admins_only` | no | Default `all` |
| `limit` | integer | no | Max items (default 50, max 500) |
| `since` | string | no | Earliest day (YYYY-MM-DD, local daycare day) |
| `until` | string | no | Latest day (YYYY-MM-DD, local daycare day) |
| `view` | `full` \| `brief` | no | `full` (default) or `brief` |

Example response (full):

```json
{"tab":"all","count":2,"countsByTab":{"teachers_and_admins":39,"admins_only":1},"messages":[{"id":"msg00000000000000001","tab":"teachers_and_admins","date":"2026-12-11T03:18:40.707Z","day":"2026-12-10","fromParent":false,"sender":"Example Daycare Office","message":"Reminder: picture day is Friday.","images":[{"url":"https://firebasestorage.googleapis.com/v0/b/example/o/photo1.jpg","thumbnailUrl":"https://firebasestorage.googleapis.com/v0/b/example/o/thumb_photo1.jpg"}],"files":[],"children":[{"guid":"child00000000000001","name":"Child A"}],"childrenScope":"tagged","broadcast":true},{"id":"msg00000000000000002","tab":"admins_only","date":"2026-12-09T15:02:10.000Z","day":"2026-12-09","fromParent":true,"sender":"parent","message":"Child A will be picked up early on Thursday.","images":[],"files":[],"children":[{"guid":"child00000000000001","name":"Child A"}],"childrenScope":"tagged"}]}
```

Example response (`view: "brief"`):

```json
{"tab":"all","count":2,"countsByTab":{"teachers_and_admins":39,"admins_only":1},"messages":["2026-12-10 | teachers_and_admins | Example Daycare Office | Child A | Reminder: picture day is Friday. | 1 img","2026-12-09 | admins_only | parent | Child A | Child A will be picked up early on Thursday."]}
```

Notes:

- The server makes one query for the family's messages and splits them by `isPrivateMessage` (`false` = Teachers and Admins, `true` = Admins Only), as the portal does.
- `countsByTab` counts the messages fetched for this call, before the `tab` and date filters. When `tab` is not `all`, the server fetches up to twice `limit` messages so the chosen tab can still fill `limit`.
- `childrenScope` is `tagged` when the message names family children, or `family` when it names none (then all family children are listed). `broadcast: true` marks messages sent to more than one family.
- `sender` is `parent` for messages the family sent.

### `childpilot_list_activity`

Daily activity feed for all children, newest first, with photo URLs. Entries hidden from the parent portal are omitted.

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer | no | Max items (default 50, max 500) |
| `since` | string | no | Earliest day (YYYY-MM-DD, local daycare day) |
| `until` | string | no | Latest day (YYYY-MM-DD, local daycare day) |
| `type` | `photo` \| `photos` \| `video` \| `meal` \| `nap` \| `reminder` \| `potty` \| `medicine` \| `incident` \| `check_in` \| `check_out` \| `curriculum` | no | Filter by activity type; `photos` means any entry with images |
| `view` | `full` \| `brief` | no | `full` (default) or `brief` |

Example response (full):

```json
{"count":2,"fetched":2,"activities":[{"id":"act00000000000000001","type":"check_out","date":"2026-12-11T23:02:50.697Z","day":"2026-12-11","time":"17:02","message":"Child A has been checked out of Room 2 by Parent","images":[],"files":[],"children":[{"guid":"child00000000000001","name":"Child A"}]},{"id":"act00000000000000002","type":"nap","date":"2026-12-11T20:25:00.000Z","day":"2026-12-11","time":"14:25","message":"Nap ended.","napStart":"12:16","napEnd":"14:25","images":[],"files":[],"children":[{"guid":"child00000000000002","name":"Child B"}],"sharedWithClass":true}]}
```

Example response (`view: "brief"`):

```json
{"count":2,"activities":["2026-12-11 | 17:02 | check_out | Child A | Child A has been checked out of Room 2 by Parent","2026-12-11 | 14:25 | nap | Child B | Nap ended."]}
```

Notes:

- `type` labels: `photo`, `video`, `meal`, `nap`, `reminder`, `potty`, `medicine`, `incident`, `check_in`, `check_out`, `curriculum`, or a daycare custom activity name.
- `time` is the daycare's local time as recorded on the entry.
- `fetched` is how many entries were read before filtering. With `type` or a date filter the server reads more entries (at least 150) and then filters.
- `sharedWithClass: true` marks entries posted to several families (for example a room-wide nap or photo).

### `childpilot_list_daily_summaries`

Per-day, per-child summaries: check-in and check-out times, meals, naps, activity counts, photo count and one line per entry. Built from the activity feed (see [Data notes and caveats](#data-notes-and-caveats)).

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `days` | integer | no | Number of most recent days with activity (default 7, max 120) |
| `since` | string | no | Earliest day (YYYY-MM-DD, local daycare day) |
| `until` | string | no | Latest day (YYYY-MM-DD, local daycare day) |
| `view` | `full` \| `brief` | no | `full` (default) or `brief` |

Example response (full):

```json
{"count":1,"timezone":"America/Chicago","note":"Derived by grouping the activity feed per local day and child, as the portal's Daily Summary view does.","summaries":[{"day":"2026-12-11","child":{"guid":"child00000000000002","name":"Child B"},"counts":{"check_out":1,"potty":1,"nap":2,"check_in":1},"checkIn":"07:55","checkOut":"17:02","meals":[],"naps":[{"start":"12:16","end":"14:25","message":"Nap ended."}],"photos":0,"entries":["17:02 | check_out | Child B has been checked out of Room 1 by Parent","14:42 | potty","07:55 | check_in | Child B has been checked into Room 1 by Parent"]}]}
```

Example response (`view: "brief"`):

```json
{"count":1,"summaries":["2026-12-11 | Child B | in 07:55 | out 17:02 | check_out:1,potty:1,nap:2,check_in:1 | photos:0"]}
```

Notes: `days` counts days that have activity, not calendar days. `since`/`until` override `days`.

### `childpilot_list_photos`

Photo URLs from the activity feed and from messages, newest first.

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer | no | Max items (default 50, max 500) |
| `since` | string | no | Earliest day (YYYY-MM-DD, local daycare day) |
| `until` | string | no | Latest day (YYYY-MM-DD, local daycare day) |
| `view` | `full` \| `brief` | no | `full` (default) or `brief` |

Example response (full):

```json
{"count":1,"photos":[{"source":"activity","activityId":"act00000000000000003","type":"photo","date":"2026-12-10T19:30:00.000Z","day":"2026-12-10","url":"https://firebasestorage.googleapis.com/v0/b/example/o/photo2.jpg","thumbnailUrl":"https://firebasestorage.googleapis.com/v0/b/example/o/thumb_photo2.jpg","caption":"Outdoor play","children":[{"guid":"child00000000000001","name":"Child A"}]}]}
```

Example response (`view: "brief"`):

```json
{"count":1,"photos":["2026-12-10 | activity | Child A | Outdoor play | https://firebasestorage.googleapis.com/v0/b/example/o/photo2.jpg"]}
```

Notes: `source` is `activity` or `message`. Photo URLs point to Firebase Storage and may carry an access token in the URL.
### `childpilot_list_events`

School calendar events (holidays, closures, events), sorted by start date.

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `start` | string | no | Earliest day (YYYY-MM-DD, local daycare day) |
| `end` | string | no | Latest day (YYYY-MM-DD, local daycare day) |
| `view` | `full` \| `brief` | no | `full` (default) or `brief` |

Example response (full):

```json
{"count":2,"events":[{"id":"evt00000000000000001","name":"Winter Break","start":"2026-12-21","end":"2027-01-01","startTime":null,"endTime":null,"holiday":true,"blackout":true,"children":[{"guid":"child00000000000001","name":"Child A"},{"guid":"child00000000000002","name":"Child B"}]},{"id":"evt00000000000000002","name":"Picture Day","start":"2026-12-18","end":"2026-12-18","startTime":null,"endTime":null,"holiday":false,"blackout":false,"children":[{"guid":"child00000000000001","name":"Child A"},{"guid":"child00000000000002","name":"Child B"}]}]}
```

Example response (`view: "brief"`):

```json
{"count":2,"events":["2026-12-18 | Picture Day","2026-12-21 | to 2027-01-01 | Winter Break | holiday | closed"]}
```

Notes: events belong to the daycare, so every event is tagged with all family children. `blackout` marks days the daycare is closed. A date range keeps events that overlap it.

### `childpilot_get_ical_feed_url`

The family's iCal subscription URL for the school calendar, from the Cloud Function `getIcalFeedUrl`.

Parameters: none.

Example response:

```json
{"url":"https://us-central1-quickkidz-c0638.cloudfunctions.net/getIcalFeed?token=EXAMPLE_FEED_TOKEN","note":"Subscribe to this URL from a calendar app. It contains a secret token; treat it like a password."}
```

Notes: anyone with this URL can read the calendar, so do not paste it into shared places.

### `childpilot_get_billing_summary`

Family balance and open invoice totals for the whole family.

Parameters: none.

Example response:

```json
{"familyBalance":0,"familyBalanceV2":0,"openInvoiceBalanceSum":0,"openInvoices":0,"invoiceCount":35,"currency":"USD (amounts in dollars)","children":[{"guid":"child00000000000001","name":"Child A"},{"guid":"child00000000000002","name":"Child B"}]}
```

Notes: `familyBalance` and `familyBalanceV2` are the two balance fields stored on the family record. `openInvoiceBalanceSum` is the sum of invoice balances, and `openInvoices` counts invoices whose balance is not 0. See [Billing amounts](#billing-amounts).

### `childpilot_list_invoices`

Family invoices, newest first, with amounts, balances, due dates, line items and the child each invoice is for.

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer | no | Max items (default 100, max 1000) |
| `unpaidOnly` | boolean | no | Only invoices that are unpaid or still have a balance |
| `view` | `full` \| `brief` | no | `full` (default) or `brief` |

Example response (full):

```json
{"count":1,"currency":"USD (amounts in dollars)","invoices":[{"id":"inv00000000000000001","date":"2026-12-01T06:00:00.000Z","day":"2026-12-01","dueDay":"2026-12-01","description":"December tuition","type":"Tuition","amount":100,"balance":0,"paid":true,"discountAmount":0,"lateFee":0,"items":[{"name":"Tuition","debit":100}],"memo":null,"children":[{"guid":"child00000000000001","name":"Child A"}]}]}
```

Example response (`view: "brief"`):

```json
{"count":1,"invoices":["2026-12-01 | Child A | December tuition | amt 100 | bal 0 | paid | due 2026-12-01"]}
```

Notes: when an invoice has no child, it is tagged with all family children. `unpaidOnly` keeps invoices where `paid` is false **or** the balance is above 0.

### `childpilot_list_payments`

Family payments, newest first. Card and bank tokens are never returned.

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer | no | Max items (default 50, max 1000) |
| `view` | `full` \| `brief` | no | `full` (default) or `brief` |

Example response (full):

```json
{"count":1,"currency":"USD (amounts in dollars)","payments":[{"id":"pay00000000000000001","date":"2026-12-01T14:00:00.000Z","day":"2026-12-01","amount":100,"fee":0,"method":"ECheck ending in ***0000","confirmationNumber":"000000","payer":"Parent One","description":null,"invoicesApplied":1,"children":[{"guid":"child00000000000001","name":"Child A"}],"childrenScope":"family"}]}
```

Example response (`view: "brief"`):

```json
{"count":1,"payments":["2026-12-01 | amt 100 | ECheck ending in ***0000 | #000000"]}
```

Notes: payments are recorded per family, so each payment is tagged with all family children and `childrenScope: "family"`.

### `childpilot_list_documents`

School documents and forms, grouped like the portal: `required`, `optional` and `resources` (download-only), with completion state, submissions and the children each applies to, plus other family uploads.

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `group` | `all` \| `required` \| `optional` \| `resources` | no | Only documents in this group (default `all`) |
| `view` | `full` \| `brief` | no | `full` (default) or `brief` |

Example response (full):

```json
{"count":2,"countsByGroup":{"required":1,"optional":0,"resources":1},"incompleteRequired":1,"documents":[{"id":"doc00000000000000001","name":"Enrollment Form","description":null,"group":"required","groupName":null,"completed":false,"requiredFor":[{"guid":"child00000000000001","name":"Child A"}],"isForm":true,"fillablePdf":false,"url":null,"createdDate":"2026-08-01T12:00:00.000Z","submissions":[],"children":[{"guid":"child00000000000001","name":"Child A"}]},{"id":"doc00000000000000002","name":"Parent Handbook","description":null,"group":"resources","groupName":null,"completed":false,"requiredFor":[],"isForm":false,"fillablePdf":false,"url":"https://firebasestorage.googleapis.com/v0/b/example/o/handbook.pdf","createdDate":"2026-07-15T12:00:00.000Z","submissions":[],"children":[{"guid":"child00000000000001","name":"Child A"}]}],"otherFamilyUploads":[{"id":"upl00000000000000001","name":"Immunization record","date":"2026-08-03T12:00:00.000Z","url":"https://firebasestorage.googleapis.com/v0/b/example/o/upload.pdf","child":{"guid":"child00000000000001","name":"Child A"}}]}
```

Example response (`view: "brief"`):

```json
{"count":2,"countsByGroup":{"required":1,"optional":0,"resources":1},"incompleteRequired":1,"documents":["required | not done | Enrollment Form | Child A","resources | not done | Parent Handbook | Child A"]}
```

Notes: `countsByGroup` and `incompleteRequired` always cover all documents, even when `group` filters the list. The brief view leaves out `otherFamilyUploads`. See [Documents grouping](#documents-grouping).

### `childpilot_get_family_profile`

All children (status, birth date, allergies), guardians, authorized pickups, emergency contacts and the family check-in code.

Parameters: none.

Example response:

```json
{"family":{"name":"Example Family","status":"active","checkInCode":"0000"},"daycare":"Example Daycare","children":[{"id":"child00000000000001","name":"Child A","status":"active","dateOfBirth":"2020-01-01","gender":null,"enrollmentDate":"2024-08-01","allergies":[],"photoUrl":null,"checkInCode":null}],"guardians":[{"id":"gua00000000000000001","name":"Parent One","relationship":"Parent","email":"parent@example.com","primaryPhone":"555-0100","alternatePhone":null,"address":"1 Example St, Exampletown, TX, 00000","children":[{"guid":"child00000000000001","name":"Child A"}]}],"authorizedPickups":[],"emergencyContacts":[],"otherContacts":[]}
```

Notes: contacts are split by ChildPilot's contact type: guardians, authorized pickups and emergency contacts. Any other type goes to `otherContacts`. The check-in code is sensitive; treat it like a PIN.
## How it works

### Sign-in and tokens

1. On the first call, the server looks for a cached session in the token cache.
2. If the cached ID token is valid for more than 60 more seconds and belongs to the configured email, it is used as is.
3. Otherwise the server exchanges the cached refresh token for a new ID token (`POST https://securetoken.googleapis.com/v1/token`).
4. If there is no usable refresh token, or the refresh token is rejected, the server signs in with `CHILDPILOT_EMAIL` and `CHILDPILOT_PASSWORD` (`POST https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword`). The password is sent only in this step.
5. Data is read with the ID token as a bearer token from the Firestore REST API (`https://firestore.googleapis.com/v1/projects/<project>/databases/(default)/documents/...`). If Firestore answers 401, the token is refreshed once and the request is repeated.
6. A failed password login (wrong password, unknown email, disabled user) starts a persisted backoff: 1 minute after the first failure, doubling with each consecutive failure, up to 1 hour. A successful login clears it. While the backoff is active, the server returns `login_backoff` without contacting Firebase.

ID tokens last about one hour. Refresh tokens are long-lived until revoked.

### Caches

| File | Default location | Mode | Contents |
| --- | --- | --- | --- |
| Token cache | `~/.cache/childpilot-mcp/session.json` | 600 | Email, Firebase uid, refresh token, ID token and its expiry. Never the password. |
| Roster cache | `~/.cache/childpilot-mcp/roster.json` | 600 | Per uid: daycare name and alias, family id, guardian id, family check-in code, and each child's id, name and status, with `fetchedAt`. |
| Login guard | `~/.cache/childpilot-mcp/login-guard.json` | 600 | Failed login count and the time the next login is allowed. Deleted after a successful login. |

The cache directory is created with mode 700. Set `CHILDPILOT_CACHE_DIR`, `CHILDPILOT_TOKEN_FILE` or `CHILDPILOT_ROSTER_FILE` to change the locations. With `CHILDPILOT_NO_TOKEN_CACHE=1`, tokens stay in memory only.

The roster is rebuilt when it is older than `CHILDPILOT_ROSTER_MAX_AGE_HOURS` (default 24), or on demand with `childpilot_healthcheck` and `refreshRoster: true`. Within one process the roster and the daycare and family documents are also kept in memory.

### Server-side child tagging

Every tool returns data for **all** children in the family, and no tool accepts a child parameter. Instead, the server tags each item with the children it concerns, using the roster:

- **Activity, photos from activity, daily summaries:** tagged with the family children listed on the entry. Room-wide entries list every child in the room; children from other families are dropped. Entries shared with several families carry `sharedWithClass: true`.
- **Messages and message photos:** tagged with the family children named on the message (`childrenScope: "tagged"`). A message that names none of them is treated as family-wide and tagged with all children (`childrenScope: "family"`). Messages sent to several families carry `broadcast: true`.
- **Invoices:** tagged with the invoice's child; if none, with all children.
- **Payments, events, billing summary:** family-wide, tagged with all children.
- **Documents:** tagged with the children the document is required for, or otherwise with the active children it is accessible to.
- **Profile contacts:** tagged with the children listed for that contact, or all children if none are listed.

Why no filters: a filter that the assistant fills in can silently drop a sibling (for example when a name is misspelled or a post is class-wide). Returning everything with tags lets the assistant answer for each child from one call, and keeps request volume low.

In `view: "brief"`, children are shown by first name, joined with `+`.

### Request volume

Measured offline against fixtures with 4 children. Counts are Firestore requests plus Cloud Function calls; `+1 auth` means one extra sign-in request.

| Tool | Cold (first start, empty caches) | Warm (new process, valid cached token and roster) |
| --- | --- | --- |
| `childpilot_healthcheck` | 2 + 1 auth | 0 |
| `childpilot_list_messages` | 3 + 1 auth | 1 |
| `childpilot_list_activity` | 4 + 1 auth | 2 |
| `childpilot_list_daily_summaries` | 4 + 1 auth | 2 |
| `childpilot_list_photos` | 5 + 1 auth | 3 |
| `childpilot_list_events` | 3 + 1 auth | 1 |
| `childpilot_get_ical_feed_url` | 3 + 1 auth (1 is the Cloud Function) | 1 |
| `childpilot_get_billing_summary` | 4 + 1 auth | 2 |
| `childpilot_list_invoices` | 3 + 1 auth | 1 |
| `childpilot_list_payments` | 3 + 1 auth | 1 |
| `childpilot_list_documents` | 8 + 1 auth (2 + number of children) | 6 |
| `childpilot_get_family_profile` | 8 + 1 auth (2 + number of children) | 6 |

- **Cold** means no token cache and no roster cache: one password sign-in, then 2 requests to build the roster (the user profile and the children query).
- **Warm** means a new server process with a cached ID token that is still valid and a fresh roster. If the cached ID token has expired, add 1 token refresh.
- Within one process, later calls to activity, daily summaries and photos skip the daycare document after the first read, so they cost 1 less.
- Documents and profile read one document per child, so their cost grows with the number of children.
- Retries are not included.

### Errors, timeouts and retries

Every request has a timeout (`CHILDPILOT_TIMEOUT_MS`, default 20 seconds). Network errors, HTTP 5xx and HTTP 429 are retried up to 2 times. For 429, `Retry-After` is honored up to 10 seconds; otherwise the waits are about 1 and 2 seconds.

Tool errors are returned as `isError` results with JSON:

```json
{"error":"AuthError","cause":"credential_rejected","step":"sign in","message":"Firebase rejected the login (INVALID_LOGIN_CREDENTIALS)","fix":"Check CHILDPILOT_EMAIL and CHILDPILOT_PASSWORD."}
```

`cause` is one of `credential_missing`, `credential_rejected`, `login_backoff`, `rate_limited`, `timeout`, `network_error`, `session_expired`, `permission_denied`, `not_found`, `http_error`, `parse_error`, `unknown`. Messages are redacted so passwords and tokens never appear.

## Data notes and caveats

### Daily summaries are synthesized

ChildPilot does not store daily summaries. The portal's Daily Summary view shows that day's activity entries for one child. `childpilot_list_daily_summaries` does the same: it groups the activity feed by local day and child, then derives check-in (the earliest), check-out (the latest), meals, naps, counts and photo counts. Entries that list children but none from the family are skipped. This matches the portal's behavior as observed, but it is the server's reconstruction, not a stored record.

### Billing amounts

The server labels amounts `USD (amounts in dollars)`, and the numbers look like dollars, but the unit has not been independently confirmed. Compare one invoice with a statement or receipt before relying on amounts. Also, an invoice can have `paid: false` while its `balance` is 0, so check both fields (or the billing summary) to decide whether something is owed. The invoice query does not apply the portal's `date <= now` filter, so future-dated invoices, if the daycare creates any, are included.

### Documents grouping

Grouping follows the portal's logic as observed: `downloadOnly` documents are `resources`; a document is `required` when it is marked required (or required for pre-registration, or needs parent and teacher completion) and is required for at least one active child; everything else is `optional`. Edge cases:

- The portal's pre-registration window check and birth-date-range rules are not replicated, so a document limited by a child's birth date or by the pre-registration period can be grouped differently than in the portal.
- Children with status `inactive` or `graduated` are left out when deciding which children a document is required for or accessible to.
- Documents hidden from parents are omitted.
- `completed` is based on the family's submissions. For forms that need parent and teacher completion, the parent's completion is required.

### Other notes

- `day` values use `CHILDPILOT_TIMEZONE` (default `America/Chicago`). A `since` bound on activity is applied to the query as midnight UTC, then filtered again by local day, so results stay correct.
- Inactive and graduated children stay on the roster, so their past activity and records are still returned and tagged.
- The calendar lists events only. Meals, lessons and sign-ups that the portal calendar can also show are not included.
- Photo and document URLs point to Firebase Storage and can contain access tokens.

## Troubleshooting

| Symptom | Cause | What to do |
| --- | --- | --- |
| `cause: "credential_missing"` | No cached session and email or password not set | Set `CHILDPILOT_EMAIL` and `CHILDPILOT_PASSWORD` in the client config or `.env`. Remember the `.env` file is read from the working directory. |
| `cause: "credential_rejected"` | Firebase rejected the email or password | Check both values. Each failure extends the backoff. |
| `cause: "login_backoff"` | Too many failed logins | Fix the credentials, then wait for the time in the message. To clear it now, delete `login-guard.json` from the cache directory. |
| `cause: "rate_limited"` | HTTP 429 or Firebase `TOO_MANY_ATTEMPTS` | Wait and retry later. Do not loop. |
| `cause: "session_expired"` | Token rejected and sign-in could not recover | Delete the token cache and call again. |
| `cause: "permission_denied"` | Firestore rules refused the read | The account may not have parent access, or the private API changed. |
| `cause: "parse_error"` or `http_error` | Unexpected response | ChildPilot's private API may have changed. If sign-in fails with an API key error, the public web key may have rotated; set `CHILDPILOT_FIREBASE_API_KEY`. |
| Wrong or missing children | Stale roster | Call `childpilot_healthcheck` with `refreshRoster: true`. |
| Server does not start | Node older than 22, or (from source) not built | Check `node --version`. If you run from source, run `npm run build`. |

ChildPilot sign-in does not use sign-in codes, so there is no code-submission tool.

**Clearing the caches:** stop the server, then delete the cache directory (default `~/.cache/childpilot-mcp`). The next call signs in again and rebuilds the roster.

**Healthcheck output:** `childpilot_healthcheck` returns `ok`, the daycare, the children with their status, `rosterFetchedAt`, `token` (`cached`, `idTokenExpiresAt`, `idTokenValid`), `authStats` (`passwordLogins` and `refreshes` since the process started), `firestoreRequests`, `credentialsConfigured` and `timezone`. Over Streamable HTTP each request gets a new server instance, so the counters restart and only the disk caches carry over.

## Security and privacy

- Credentials come only from environment variables or a local `.env` file. The password is never written to disk.
- The token cache holds refresh and ID tokens, which grant access to the account. It is written with mode 600 in a mode 700 directory. Protect it like a password.
- The server is read-only. It never writes to ChildPilot and never calls the portal's audit or read-log endpoints.
- Data stays between your machine and ChildPilot's Firebase backend, plus the MCP client you connect. The server sends no telemetry.
- Responses can include children's records, contact details, billing data, the check-in code and the iCal feed URL. Treat tool output as private.
- Error messages are redacted.

## Development

Run these in `server/`:

```bash
npm ci
npm run build          # TypeScript -> dist/
npm run typecheck
npm test               # build + offline tests (vitest), no network
npm run test:coverage
npm run test:live      # read-only live smoke test against your account; prints counts and shapes only
npm run mcpb           # build the Claude Desktop bundle: mcpb-build/childpilot-mcp-0.1.1.mcpb
npm pack               # local tarball
```

The offline tests use scrubbed fixtures and a fake Firebase Auth and Firestore. `tests/sync.test.ts` checks that this README stays in sync with the code: the tool table lists exactly the registered tools, every tool has a reference section, every parameter in the tool schemas is documented in that tool's section, and every environment variable read by the source is in the configuration table (and vice versa).

CI (GitHub Actions) runs on Node 22 and 24: install, build, tests with coverage, and `npm pack --dry-run`. Dependabot checks npm packages and GitHub Actions weekly.

## Changelog and license

- API map: [docs/API-MAP.md](docs/API-MAP.md)
- OpenAPI description: [docs/openapi.yaml](docs/openapi.yaml)
- Changelog: [CHANGELOG.md](CHANGELOG.md)
- License: [MIT](LICENSE)
