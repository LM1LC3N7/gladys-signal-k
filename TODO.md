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
- **Identity**: 12 hex digits of sha256(uuid, else mmsi), never logged. No identifier: no
  device rather than devices that would change later. The name of the boat is not used.
- **Badges**: `local` with a current value at least, else `unreachable`. The global status
  is connected only with a current value.
- **401/403 on the vessel route**, token set: a truncated salted mark is kept in `/data`,
  the readings stop until another token or the test button (an explicit click). Without a
  token: "access needed", asked again every 5 min.
- **Access request**: one per click, its answer asked every 10 s for 1 h; `readwrite` only
  if the switches option is on. The token goes to the configuration (tried again every 30 s
  if Gladys refuses it, used meanwhile). The request address and the token are never in
  `/data` nor in the logs: after a restart, click again.
- **Switches**: option off, `text`/`select` and not `switch`, since a boat switch may be a
  pump or a windlass. One PUT typed as the leaf, 3.4 s in all with the reading back;
  400/401/403/404/405/501 are clear refusals, anything else "sent, without confirmation",
  one more reading 5 s later. A reading started before a command never overwrites it.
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
  public demo server (anonymous, HTTPS). The access request and the commands were only tried on
  fake servers.

## Next

- Feedback from a real boat (switches above all: their plugins differ).
- WebSocket deltas if someone needs faster values.
