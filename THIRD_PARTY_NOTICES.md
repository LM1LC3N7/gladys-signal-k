# Third-party notices

No third-party code is copied into this integration, and nothing but the Gladys SDK
is installed at runtime.

## Signal K

The Signal K server (<https://github.com/SignalK/signalk-server>, Apache-2.0) runs on
the user's machine and is only talked to, over HTTP. The routes and the paths come from
the official Signal K specification (<https://signalk.org/specification/>, CC BY-SA)
and from the documentation of the server. No text of the specification and no line of
code of the project is copied. The data of the tests is made up.

`assets/logo.png`, shown on `cover.png`, is the official Signal K logo, unmodified,
from the repository of the server. Signal K and its logo are marks of their owners;
they are used here only to name the software this integration talks to. This
integration is unofficial and not affiliated with the Signal K project.

## gladys-testkit

`test/kit/` is copied from `gladys-testkit` (Apache-2.0): fake HTTP servers, test
certificates and clocks, used by the tests only, never in the image.
