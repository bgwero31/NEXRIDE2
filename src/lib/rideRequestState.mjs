// Shared, deterministic checks used by every rider and driver client.
export const REQUEST_TTL_MS = 15 * 60 * 1000;
export const REQUEST_CLOCK_TOLERANCE_MS = 60 * 1000;
const text = (value) => typeof value === "string" && value.trim().length > 0;
const amount = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;

export function isRealRideRequest(value, city, id) {
  return Boolean(value && typeof value === "object" &&
    text(value.riderId) && text(value.id) && value.id === id &&
    text(value.city) && value.city === city &&
    text(value.pickupName) && text(value.dropoffName) &&
    amount(value.offerPrice) && amount(value.createdAt));
}

export function requestDeadline(value) {
  if (!amount(value?.createdAt)) return 0;
  const limit = value.createdAt + REQUEST_TTL_MS;
  return amount(value.expiresAt) ? Math.min(value.expiresAt, limit) : limit;
}

export function isOpenRideRequest(value, city, id, now = Date.now()) {
  return isRealRideRequest(value, city, id) && value.status === "open" &&
    !value.matchedDriverId && !value.matchedTripId &&
    value.createdAt <= now + REQUEST_CLOCK_TOLERANCE_MS && now < requestDeadline(value);
}

export function claimRideRequest(value, { city, id, riderId, driverId, tripId, agreedPrice, expectedFare, offerId, now = Date.now() }) {
  if (!isOpenRideRequest(value, city, id, now) || value.riderId !== riderId ||
      riderId === driverId || !text(driverId) || !text(tripId) || !amount(agreedPrice) ||
      (expectedFare !== undefined && value.offerPrice !== expectedFare)) return undefined;
  return { ...value, status: "matched", matchedDriverId: driverId, matchedTripId: tripId,
    agreedPrice, ...(text(offerId) ? { matchedOfferId: offerId } : {}), matchedAt: now, updatedAt: now };
}

export function rollbackRideClaim(value, tripId, now = Date.now()) {
  if (!value || value.status !== "matched" || value.matchedTripId !== tripId) return undefined;
  const { matchedDriverId, matchedTripId, matchedAt, matchedOfferId, agreedPrice, ...rest } = value;
  return { ...rest, status: "open", updatedAt: now };
}
