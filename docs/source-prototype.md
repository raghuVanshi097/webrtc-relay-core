# Source prototype notes

This document records the behavior in the `watch-party` repository at the time this core was created. It is not normative API documentation; inspect the source before porting behavior.

## Existing algorithm boundaries

- [`capacity.mjs`](../../watch-party/capacity.mjs): parses optional Mbps caps, converts a configured budget into conservative slots, and updates host/relay capacity estimates using sustained healthy/pressure samples and cooldowns.
- [`stream-routing.mjs`](../../watch-party/stream-routing.mjs): reconciles media edges by adding new targets before removing obsolete ones; rolls back partial additions on failure and keeps failed removals tracked.
- [`app.js`](../../watch-party/app.js): collects WebRTC peer stats, estimates a stream rate, ranks eligible relays, chooses one or two relays, creates a direct-overflow parent map, sends relay telemetry, publishes route state, applies pressure/recovery hysteresis, and manages stream handoff acknowledgements/timeouts.
- [`tests/`](../../watch-party/tests): pure helper tests and a Playwright integration suite using synthetic canvas capture.

## Important prototype behavior

- Direct delivery remains the initial route. The host can auto-balance after sustained pressure or manually select a two-relay test route.
- Automatic relay selection is capped at two peers. Manual route application expects two eligible peers. It is not an arbitrary-depth tree planner.
- A configured cap is a placement ceiling; a blank cap triggers cautious estimates/probes. RTP rates, available outgoing bitrate, and quality-limitation reasons are signals, not hard shapers.
- The current app keeps direct overflow if relay capacity does not fit. It has a make-before-break-style edge update and uses a decoded-frame acknowledgement before retiring an old delivery path.
- Relay selection/routing is currently app-coupled. The pure capacity and edge helpers are not the complete routing algorithm.

## What the standalone core changes

The new core starts with a generalized bounded-fan-out/depth planner and an independent topology validator. It deliberately does not copy the prototype's host/relay state machine, Trystero state/action protocol, DOM, or media handoff code yet. Those should be extracted behind contracts only after the algorithmic behavior and target metrics are agreed on.

## Existing baseline checks

When this project was created, the two helper suites in `watch-party` were run successfully: 7 capacity tests and 4 stream-routing tests. The browser acceptance suite was not run during that check. The new core's own tests are independent and are reported by `npm test`.
