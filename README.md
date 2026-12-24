# gladys-signal-k

[Gladys Assistant](https://gladysassistant.com) external integration for a
**Signal K** server: the instruments of a boat (or a camper van) become Gladys
devices: navigation, weather, batteries, solar, chargers, tanks, engines, rooms;
position and switches as options, off by default. Local network only.
**Unofficial integration, not affiliated with the Signal K project. Never tested on
a real boat** (fake servers written from the official documentation, public demo
server, a real Signal K server 2.38.2 with test switches). Not for navigation nor safety alarms.

User documentation: [docs/en.md](docs/en.md) · [docs/fr.md](docs/fr.md).

## How it works

```
Gladys ⇄ SDK ⇄ src/app.js (SignalKApp)   pace, statuses, badges, publications
                 ├─ src/client.js         the Signal K routes used
                 │    └─ src/http.js      one bounded HTTP exchange, certificate check
                 ├─ src/catalog.js        vessel tree -> things and readings (freshness)
                 │    └─ src/convert.js   SI units -> Gladys units
                 ├─ src/devices.js        things -> devices and states (pure)
                 ├─ src/switches.js       one PUT, then a reading back
                 ├─ src/access.js         the access request
                 ├─ src/identity.js       which boat is it? (pure)
                 └─ src/memory.js         /data: client id, refused token, boats (marks)
                      └─ src/store.js
```

- **Reading**: `GET /signalk` (without the token), then
  `GET /signalk/v1/api/vessels/self` with it, one at a time, every 30 s to 15 min. A
  failure is tried again from 30 s doubling to 5 min, never sooner than the interval;
  `Retry-After` is obeyed up to 1 h.
- **Freshness**: the `timestamp` of a value against the `Date` header of the server
  (`meta.timeout` between 1 min and 1 h, else 10 min; 1 h for events and switches).
  Neither an old value nor one in an unexpected unit is published.
- **Token**: sent only once the certificate is checked, never through a redirect. A
  401/403 on the vessel route stops the readings; a truncated salted mark of the token
  in `/data` keeps it from being sent again after a restart. A refused command never
  discards it.
- **Commands**: one `PUT`, 3.4 s with the reading back, never sent again. "Off" goes out
  at once, in place of an "on" under way and whatever the last reading said. Exception:
  refused while it is not known whether the server is still on the same boat (question in
  the status, answered by the "Same boat as before" button; or, after a restart, a check
  that fails twice), since it could stop something on another boat.
- **Bounds**: 4 MiB for the vessel, 64 KiB otherwise, 100 devices, 120 states per
  reading and 240 per minute, the changed ones first.
- **Identity**: `<kind>:<12 hex digits of sha256(uuid or mmsi)>-<Signal K key>`, from the
  first identifier known. The identifiers seen since are kept as salted marks in `/data`;
  a boat is recognised by its uuid (its MMSI without one), by the token proof, or by the user (a button).

## Development

```bash
npm install
npm test                                        # node --test, loopback only
npm run lint && npm run format:check
npm run audit                                   # production dependencies
node scripts/mutants.mjs                        # mutation check of the guards (scripts/mutants.json)
npx github:GladysAssistant/integration-store .  # store admission checks
```

The tests run against the SDK's fake Gladys, a scripted Signal K client on a virtual
clock (`test/helpers/`), and local HTTP(S) servers with a real sped-up clock
(`test/kit/`, from gladys-testkit). No test touches the Internet.

`cover.png`: `npm run cover` draws it without the logo; `assets/logo.png` is then
placed on it, unmodified.

## Credits

- [Signal K](https://signalk.org): only its HTTP interface is used, from its official
  documentation; no code of the project is copied (see
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)). Signal K and its logo are marks of
  their owners.

## Releasing

**Actions → Release → Run workflow** (patch / minor / major): bumps the version in
`package.json` and the manifest, rolls `CHANGELOG.md`, tags, builds the multi-arch
image to GHCR and publishes the GitHub Release.

## License

Apache-2.0.
