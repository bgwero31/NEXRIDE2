# NEXRIDE Realtime Database governance

- `database.rules.json` is the ruleset published in Firebase project `nexride2` on 2026-12-20 (Harare time).
- `database.rules.next.json` is an identical snapshot of the validated rules published on 2026-12-20. The published rules bind a trip to the exact winning request reservation, enforce a 15-minute creation-based expiry, index request status, and allow the initial accepted trip status. Use `database.rules.json` for deployment. The Firebase Playground denied anonymous reads and malformed authenticated writes; a full two-driver live integration test remains outstanding.
- Both clients use `src/lib/rideRequestState.mjs`. Tests: `node --test tests/rideRequestState.test.mjs`.
- The app never treats a missing status or fare as open. On disconnect the driver feed is hidden. Only a valid open request may be claimed, and a transaction reserves it before trip creation. Unanswered requests expire after 15 minutes, including legacy requests with a valid creation time. No active trip is expired by this rule.
- The prior public database warning was resolved, but driver approval enforcement and the separate school transport authorization model still need review. Do not turn off security to resolve client permission errors.
