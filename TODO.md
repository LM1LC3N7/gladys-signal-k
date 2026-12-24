# TODO

## Status

Milestone 1: complete module, unpublished. Written from the official documentation;
never tested on a real boat.

## Decisions

- **Version** 0.1.0 set by hand in `package.json`, the lock and the manifest: first version.
- **HTTP polling, no WebSocket**: one bounded reading gives the whole boat, its dates and
  its metadata. Deltas can be added later without changing the devices.
- **Discovery** (`/signalk`) is asked without the token, at first and after a failure: the
  token is not sent to something else than a Signal K server.
- **Freshness**: age against the `Date` header of the server. `meta.timeout` kept between
  1 min and 1 h, else 10 min; `timeout: 0`, `updateContract: event` and switches 1 h. More
  than 2 min in the future or no date: unknown. States are sent without `created_at`.
- **Units**: a `meta.units` other than the SI unit expected gives an unknown value.
- **Sources**: the preferred one of the server; `values` is ignored.
- **Identity**: 12 hex digits of sha256(uuid, else mmsi) at the first meeting, never logged.
  No identifier: no device rather than devices that would change later. The name of the
  boat is not used. The real server drops the uuid when an MMSI is saved, so the
  identifiers seen are kept in `/data` as salted marks (10 boats): the same uuid, or
  the same MMSI when one side has no uuid, is the same boat. Two uuids are two boats. An
  MMSI that differs (corrected, or another boat) is asked to the user. From uuid only to
  MMSI only at the same address, it is merged alone only if the server demands a token and takes the one that read the boat
  before (one more reading without it, once). Otherwise the status asks and the button
  "Same boat as before" decides. The same pinned certificate is not used as a proof.
  `/data` unreadable while devices exist: nothing is shown until it can be read.
  Known limit: a second boat whose server is a copy of the first one (same secret), put at
  the same address with only an MMSI, would pass for it.
- **Badges**: `local` with a current value at least, else `unreachable`. The global status
  is connected only with a current value.
- **401/403 on the vessel route**, token set: a truncated salted mark is kept in `/data`,
  the readings stop until another token or the test button (an explicit click). Without a
  token: "access needed", asked again every 5 min.
- **Access request**: one per click, its answer asked every 10 s for 1 h; `readwrite` only
  if the switches option is on. The token goes to the configuration (tried again every 30 s
  if Gladys refuses it, used meanwhile). The server answers 500, not 404, for a request it
  forgot (restart): three in a row end the request, and a click after one asks again. The
  request address and the token are never in `/data` nor in the logs: after a restart,
  click again.
- **Switches**: option off, `text`/`select` and not `switch`, since a boat switch may be a
  pump or a windlass. One PUT typed as the leaf, 3.4 s in all with the reading back;
  400/401/403/404/405/501 are clear refusals, anything else "sent, without confirmation",
  one more reading 5 s later. A reading started before a command never overwrites it.
  COMPLETED with the wanted state read back is a success even if its date is old (a switch
  already there); PENDING is not.
- **Off first** (decision of the owner): sent at once, it replaces an "on" under way (its
  exchange is cut, its late answers dropped) and goes out after a failed reading or with a
  refused token. Its failure is said; never kept to be sent later: a bilge pump stopped
  hours afterwards could sink the boat. An "on" already received by the server may be done
  after the "off": the reading 5 s later shows it, nothing is sent again. Without any
  reading since the start, the switches are not known: one reading of 1.8 s at most first,
  else refused. With the option off, "off" is refused like any command.
- **"Off" refused while the boat is in doubt** (decision, review r2): the exception to "off
  first". While the status asks whether it is the same boat, an "off" could stop something
  on another boat: refused, the text names the button "Same boat as before". After a
  restart, the same when the proof (above) or `/data` fails: each is tried once more at
  once (first try of the proof 0.7 s; not after a `Retry-After`), then "off" is refused with
  its own text. Not kept to be sent later.
- **Position**: option off, rounded, no history.
- **Retry**: from 30 s doubling to 5 min, never sooner than the interval; `Retry-After` up
  to 1 h.
- **Left out**: lifetime counters, notifications, routes, other vessels, dimmers.
- **HTTPS**: the certificate is checked on the TLS socket before the request is written.
  `agent: false` made Node ignore that socket and open a clear connection of its own; found
  by the HTTPS test, removed, kept by a mutant.
- **Logo**: official one, from the repository of the server; no brand restriction found.
  Mark mentioned in the docs and the notices.

- **Sandbox and demo**: starts in Gladys (Docker image); the reading was tried once against the
  public demo server (anonymous, HTTPS). Review r1 tried the access request, the reading and the
  commands on a real Signal K server 2.38.2 (security on, test switches), review r2 the fixes made
  after it (identity, off first, forgotten request). The fixes made after r2 ("off" while the boat
  is in doubt, denied after lost) were only tried on fake servers.

## Next

- Feedback from a real boat (switches above all: their plugins differ).
- WebSocket deltas if someone needs faster values.

## Next patch

- Review r3 minors: while running, when the token proof fails after an identifier change, "off" is still sent from the last good reading (refuse it, or accept it here); just after a start, `tryNow` takes a `/data` read still in progress for a failure (wait for it).
