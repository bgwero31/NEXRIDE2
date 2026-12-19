import { strict as assert } from "node:assert";
import { test } from "node:test";
import { claimRideRequest, isOpenRideRequest, rollbackRideClaim, REQUEST_TTL_MS } from "../src/lib/rideRequestState.mjs";
const now = 1800000000000;
const r = { id: "request-1", city: "zvishavane", riderId: "rider-1", pickupName: "Pickup Road", dropoffName: "Town Centre", offerPrice: 3, createdAt: now - 1, status: "open" };
const claim = (record, driverId, tripId) => claimRideRequest(record, { city: r.city, id: r.id, riderId: r.riderId, driverId, tripId, agreedPrice: 3, expectedFare: 3, now });
test("counter-only ghosts, malformed records and missing status cannot appear or be accepted", () => {
  for (const invalid of [{ offersCount: 1, viewCount: 2, updatedAt: now }, {...r, riderId: ""}, {...r, offerPrice: 0}, {...r, status: undefined}, {...r,id:"different"}, {...r, pickupName:" "}, {...r, matchedTripId:"old"}]) {
    assert.equal(isOpenRideRequest(invalid,r.city,r.id,now),false);
    assert.equal(claim(invalid,"driver-a","trip-a"),undefined);
  }
});
test("real open requests appear only before expiry and matched/cancelled requests disappear", () => {
  assert.equal(isOpenRideRequest(r,r.city,r.id,now),true);
  for (const invalid of [{...r, createdAt: now-REQUEST_TTL_MS},{...r,status:"matched"},{...r,status:"cancelled"},{...r,expiresAt:now},{...r,city:"harare"}]) assert.equal(isOpenRideRequest(invalid,r.city,r.id,now),false);
});
test("only the first transaction claim succeeds on a shared request snapshot", () => {
  const first = claim(r,"driver-a","trip-a");
  assert.equal(first.matchedDriverId,"driver-a");
  assert.equal(claim(first,"driver-b","trip-b"),undefined);
  assert.equal(claim(first,"driver-a","trip-second"),undefined);
  assert.equal(rollbackRideClaim(first,"trip-b",now),undefined);
  assert.equal(rollbackRideClaim(first,"trip-a",now).status,"open");
});
test("fare changed during acceptance invalidates stale acceptance", () => {
  assert.equal(claim({...r,offerPrice:4},"driver-a","trip-a"),undefined);
});
