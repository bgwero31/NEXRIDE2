# NEXRIDE Realtime Database governance

- `database.rules.json` is the ruleset published in Firebase project `nexride2` on 2026-12-20 (Harare time).
- `database.rules.next.json` is a pending rules hardening draft, not deployed. It binds a trip to the winning request reservation, enforces a 15-minute creation-based expiry, and indexes status. Validate and publish in the Firebase console after both branches are deployed, then replace the current file with the exact published ruleset; do not deploy the draft automatically.
- Both clients use `src/lib/rideRequestState.mjs`. Tests: `node --test tests/rideRequestState.test.mjs`.
- The app never treats a missing status or fare as open. On disconnect the driver feed is hidden. Only a valid open request may be claimed, and a transaction reserves it before trip creation. Unanswered requests expire after 15 minutes, including legacy requests with a valid creation time. No active trip is expired by this rule.
- The prior public database warning was resolved, but driver approval enforcement and the separate school transport authorization model still need review. Do not turn off security to resolve client permission errors.
