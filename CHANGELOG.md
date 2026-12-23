# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

### Added

- Devices for the instruments of a Signal K server on the local network: boat
  navigation, weather, batteries, solar, chargers, alternators, tanks, engines
  and rooms. Only current values are published.
- Access: a button asks the server for it, or a token is pasted. A refused token
  is not sent again by itself.
- HTTPS with a self-signed certificate, by its fingerprint.
- Option, off by default: the position of the boat, rounded.
- Option, off by default: the writable switches, as an Off / On list.
- A button to test the connection.

[Unreleased]: https://github.com/LM1LC3N7/gladys-signal-k/commits/main
