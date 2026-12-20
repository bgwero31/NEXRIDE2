// File: src/app/driver/page.jsx

"use client";


import { logoutZone } from "../../lib/senditSession";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { onAuthStateChanged, signOut } from "firebase/auth";
import {
  get,
  onValue,
  push,
  query,
  orderByChild,
  equalTo,
  ref,
  runTransaction,
  set,
  update,
} from "firebase/database";
import { auth, db } from "../../lib/firebase";
import { claimRideRequest, isOpenRideRequest, rollbackRideClaim } from "../../lib/rideRequestState.mjs";

import MobileShell from "../../components/ui/MobileShell";
import FloatingTopBar from "../../components/ui/FloatingTopBar";
import BottomSheet from "../../components/ui/BottomSheet";
import ActionCard from "../../components/ui/ActionCard";
import PremiumButton from "../../components/ui/PremiumButton";
import DriverMap from "../../components/driver/DriverMap";
import DriverTripControls from "../../components/driver/DriverTripControls";
import { googleMapsDirectionsUrl } from "../../lib/googleMaps";
import {
  buildGpsPointFromPosition,
  getNearestCityFromPoint,
  normalizeCity,
  saveDetectedCity,
  saveDetectedCityLocal,
} from "../../lib/nexrideCity";
import {
  nexrideNotificationTypes,
  queueNexrideEvent,
} from "../../lib/nexrideNotifications";
import { speakNexrideStage } from "../../lib/nexrideVoice";

/* ------------------------------ Helpers ------------------------------- */

function cityLabel(city) {
  if (!city) return "City";
  return city.charAt(0).toUpperCase() + city.slice(1);
}

function money(value) {
  return Number(value || 0).toFixed(2);
}

function getMode({ online, activeTrip, completedTrip }) {
  if (completedTrip) return "completed";
  if (activeTrip) return "trip";
  if (!online) return "offline";
  return "queue";
}

/* ---------------------------- Component ------------------------------- */

export default function DriverPage() {
  const router = useRouter();

  /* ---------- Core ---------- */
  const [authReady, setAuthReady] = useState(false);
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [city, setCity] = useState("zvishavane");
  const cityKey = useMemo(() => normalizeCity(city || "zvishavane"), [city]);

  /* ---------- Data ---------- */
  const [online, setOnline] = useState(false);
  const [requests, setRequests] = useState([]);
  const [requestFeedConnected, setRequestFeedConnected] = useState(false);
  const [requestFeedError, setRequestFeedError] = useState(false);
  const [requestClock, setRequestClock] = useState(Date.now());
  const [activeTrip, setActiveTrip] = useState(null);
  const [completedTrip, setCompletedTrip] = useState(null);
  const [liveRouteInfo, setLiveRouteInfo] = useState(null);

  /* ---------- Self location (shared with DriverMap) ---------- */
  const [selfLocation, setSelfLocation] = useState(null);

  /* ---------- UI ---------- */
  const [negotiatingFor, setNegotiatingFor] = useState(null);
  const [proposedPrice, setProposedPrice] = useState("");
  const [proposedMessage, setProposedMessage] = useState("");
  const [workingRequestId, setWorkingRequestId] = useState("");
  const [savingOnline, setSavingOnline] = useState(false);
  const [sendingOffer, setSendingOffer] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  /* ---------- Refs ---------- */
  const requestsUnsubRef = useRef(null);
  // A synchronous lock prevents rapid taps from starting overlapping ride actions.
  const rideActionRef = useRef(false);
  const activeTripUnsubRef = useRef(null);
  const onlineUnsubRef = useRef(null);
  const completedTripUnsubRef = useRef(null);

  // Session-scoped memory of requests we've already "viewed" so we don't
  // hit the DB N times per snapshot.
  const viewedIdsRef = useRef(new Set());

  // Track trip identity so UI reset only runs for an actual new trip.
  const lastActiveTripIdRef = useRef("");

  // Keep fresh city in a ref so GPS callback never captures a stale value.
  const cityRef = useRef(cityKey);
  useEffect(() => { cityRef.current = cityKey; }, [cityKey]);

  // Active trip id in a ref so GPS effect doesn't restart per trip.
  const activeTripIdRef = useRef("");

  /* --------------------------- Derived --------------------------- */
  const visibleRequests = useMemo(
    () =>
      requestFeedConnected && user && online
        ? requests
          .filter((item) => item.riderId !== user.uid && isOpenRideRequest(item, cityKey, item.id, requestClock))
          .sort((a, b) => b.createdAt - a.createdAt)
        : [],
    [requests, user, online, cityKey, requestFeedConnected, requestClock]
  );

  const activeTripId = activeTrip?.id || "";

  const mode = useMemo(
    () => getMode({ online, activeTrip, completedTrip }),
    [online, activeTrip, completedTrip]
  );

  // Keep the ref in sync with the current trip id.
  useEffect(() => {
    activeTripIdRef.current = activeTripId;
  }, [activeTripId]);

  /* ------------------------- Auth bootstrap ---------------------- */
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (currentUser) => {
      setAuthReady(true);

      if (!currentUser) {
        router.push("/login");
        return;
      }

      setUser(currentUser);

      try {
        setLoadingProfile(true);
        setError("");

        const [profileSnap, settingsSnap] = await Promise.all([
          get(ref(db, `profiles/${currentUser.uid}`)),
          get(ref(db, `appSettings/${currentUser.uid}`)),
        ]);

        const profileData = profileSnap.val() || {};
        const settingsData = settingsSnap.val() || {};

        if (profileData.role && profileData.role !== "driver") {
          router.push(profileData.role === "admin" ? "/admin" : "/rider");
          return;
        }

        const savedCity =
          settingsData.city ||
          profileData.city ||
          (typeof window !== "undefined"
            ? localStorage.getItem("nexride-gps-detected-city")
            : null) ||
          "zvishavane";

        setProfile({ ...profileData, role: "driver" });
        setCity(normalizeCity(savedCity));

        try {
          localStorage.setItem("nexride-last-place", normalizeCity(savedCity));
        } catch {}
      } catch (err) {
        console.error("[DriverPage] profile load failed:", err);
        setError("Failed to load driver profile.");
      } finally {
        setLoadingProfile(false);
      }
    });

    return () => unsub();
  }, [router]);

  /* ------------------- Online status subscription ---------------- */
  useEffect(() => {
    if (!user || !cityKey) return;
    try { onlineUnsubRef.current?.(); } catch {}

    onlineUnsubRef.current = onValue(
      ref(db, `driversOnline/${cityKey}/${user.uid}`),
      (snap) => {
        const data = snap.val();
        setOnline(!!data?.online);
      }
    );

    return () => {
      try { onlineUnsubRef.current?.(); } catch {}
    };
  }, [user, cityKey]);

  /* -------------------- Requests subscription -------------------- */
  useEffect(() => {
    setRequests([]);
    setRequestFeedConnected(false);
    setRequestFeedError(false);
    if (!cityKey || !user) return;
    let live = true;
    let generation = 0;
    const clock = setInterval(() => setRequestClock(Date.now()), 1000);
    const unsubscribeConnection = onValue(ref(db, ".info/connected"), (connection) => {
      if (!live) return;
      const currentGeneration = ++generation;
      try { requestsUnsubRef.current?.(); } catch {}
      requestsUnsubRef.current = null;
      setRequests([]);
      setRequestFeedConnected(false);
      setRequestFeedError(false);
      if (connection.val() !== true) return;
      const openRequests = query(ref(db, `rideRequests/${cityKey}`), orderByChild("status"), equalTo("open"));
      requestsUnsubRef.current = onValue(openRequests, (snap) => {
        if (!live || currentGeneration !== generation) return;
        const now = Date.now();
        const list = Object.entries(snap.val() || {}).filter(([id, value]) =>
          isOpenRideRequest(value, cityKey, id, now)).map(([id, value]) => ({ ...value, id }));
        setRequestClock(now);
        setRequests(list);
        setRequestFeedConnected(true);
      }, () => {
        if (live && currentGeneration === generation) {
          setRequests([]);
          setRequestFeedConnected(false);
          setRequestFeedError(true);
        }
      });
    });
    return () => {
      live = false;
      clearInterval(clock);
      unsubscribeConnection();
      try { requestsUnsubRef.current?.(); } catch {}
      requestsUnsubRef.current = null;
    };
  }, [cityKey, user]);

  /* ------------------ Active trip (scoped to this driver) -------- */
  // Uses a query keyed by driverId — only loads MY trips, not everyone's.
  // Requires `.indexOn: ["driverId"]` in rules (safe without it too).
  useEffect(() => {
    if (!user) return;
    try { activeTripUnsubRef.current?.(); } catch {}

    const tripsQuery = query(
      ref(db, "activeTrips"),
      orderByChild("driverId"),
      equalTo(user.uid)
    );

    activeTripUnsubRef.current = onValue(tripsQuery, (snap) => {
      const data = snap.val() || {};
      const mine =
        Object.entries(data)
          .map(([id, value]) => ({ id, ...value }))
          .find((trip) => trip.driverId === user.uid) || null;

      const mineId = mine?.id || "";
      const isNewTrip = mineId !== lastActiveTripIdRef.current;
      lastActiveTripIdRef.current = mineId;
      activeTripIdRef.current = mineId;

      // Firebase snapshot updates also contain riderLive/driverLive and status.
      // The trip ID stays unchanged during the whole ride; always accept the
      // newest snapshot so the driver's map can follow the rider in real time.
      setActiveTrip(mine);
      if (isNewTrip && mine) setCompletedTrip(null);
    });

    return () => {
      try { activeTripUnsubRef.current?.(); } catch {}
    };
  }, [user]);

  /* ------------------ Completed trip fallback -------------------- */
  // When the active trip disappears (driver marked complete), keep watching
  // completedTrips for the final record, then show completed view.
  useEffect(() => {
    if (!user || !activeTripId) return;
    try { completedTripUnsubRef.current?.(); } catch {}

    completedTripUnsubRef.current = onValue(
      ref(db, `completedTrips/${activeTripId}`),
      (snap) => {
        const data = snap.val();
        if (data) {
          setCompletedTrip(data);
          setActiveTrip(null);
        }
      }
    );

    return () => {
      try { completedTripUnsubRef.current?.(); } catch {}
    };
  }, [user, activeTripId]);

  /* ------------------- Mark requests as viewed ------------------- */
  // Only fires once per request per session, tracked in a ref Set.
  useEffect(() => {
    if (!user || !profile || !online || !cityKey) return;
    if (!visibleRequests.length) return;

    let cancelled = false;
    const now = Date.now();

    (async () => {
      for (const requestItem of visibleRequests) {
        if (cancelled) break;
        if (viewedIdsRef.current.has(requestItem.id)) continue;

        try {
          const viewRef = ref(db, `rideViews/${requestItem.id}/${user.uid}`);
          const existing = await get(viewRef);
          if (existing.exists()) {
            viewedIdsRef.current.add(requestItem.id);
            continue;
          }

          await set(viewRef, {
            driverId: user.uid,
            driverName: profile.fullName || "Driver",
            driverPhone: profile.phone || "",
            carName: profile.carName || "",
            plateNumber: profile.plateNumber || "",
            driverPhotoUrl: profile.photoUrl || profile.profilePhotoUrl || "",
            city: cityKey,
            viewedAt: now,
          });

          viewedIdsRef.current.add(requestItem.id);

          queueNexrideEvent({
            type: nexrideNotificationTypes.REQUEST_VIEWED,
            city: cityKey,
            targetUid: requestItem.riderId,
            title: "Your ride was viewed",
            message: `${profile.fullName || "A driver"} viewed your NEXRIDE request.`,
            url: "/rider",
            data: { requestId: requestItem.id, driverId: user.uid, city: cityKey },
          }).catch(() => {});
        } catch (err) {
          if (process.env.NODE_ENV !== "production") {
            console.warn("[DriverPage] mark-viewed failed:", err);
          }
        }
      }
    })();

    return () => { cancelled = true; };
  }, [visibleRequests, user, profile, online, cityKey]);

  /* ------------- Single GPS watch (online + trip + display) ------------- */
  // One watchPosition for the whole driver page:
  //  - Updates `selfLocation` (DriverMap skips its own watch via prop)
  //  - Broadcasts to `driversOnline/{city}/{uid}` (city-aware)
  //  - Pushes to `activeTrips/{tripId}/driverLive` when a trip is active
  //
  // Deps: only [user, online]. City changes handled via cityRef.
  // Trip id read via activeTripIdRef so this effect does NOT restart
  // every time a trip starts or ends.
  useEffect(() => {
    if (!user || !online) return;
    if (typeof navigator === "undefined" || !navigator.geolocation) return;

    const watchId = navigator.geolocation.watchPosition(
      async (pos) => {
        try {
          const gpsPoint = buildGpsPointFromPosition(pos);
          if (!gpsPoint) return;

          // 1. Local display state (DriverMap reads this via prop)
          setSelfLocation({
            lat: gpsPoint.lat,
            lng: gpsPoint.lng,
            heading: gpsPoint.heading,
            accuracy: Number(pos.coords?.accuracy || 9999),
          });

          // 2. City-aware driversOnline broadcast
          const detected = getNearestCityFromPoint(gpsPoint);
          const currentCity = cityRef.current;
          const liveCity = detected?.cityKey || currentCity;

          if (liveCity !== currentCity) {
            try {
              await update(ref(db, `driversOnline/${currentCity}/${user.uid}`), {
                online: false,
                movedToCity: liveCity,
                lastSeen: Date.now(),
              });
            } catch {}

            setCity(liveCity);
            saveDetectedCityLocal(liveCity);
            saveDetectedCity({
              db,
              ref,
              update,
              uid: user.uid,
              cityKey: liveCity,
            }).catch(() => {});
          }

          await update(ref(db, `driversOnline/${liveCity}/${user.uid}`), {
            lat: gpsPoint.lat,
            lng: gpsPoint.lng,
            heading: gpsPoint.heading,
            city: liveCity,
            lastSeen: Date.now(),
          });

          // 3. Active-trip broadcast (read from ref → no effect restarts)
          const tripId = activeTripIdRef.current;
          if (tripId) {
            await update(ref(db, `activeTrips/${tripId}/driverLive`), {
              lat: gpsPoint.lat,
              lng: gpsPoint.lng,
              heading: gpsPoint.heading,
              updatedAt: Date.now(),
            });
          }
        } catch (err) {
          if (process.env.NODE_ENV !== "production") {
            console.warn("[DriverPage] GPS push failed:", err);
          }
        }
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 }
    );

    return () => navigator.geolocation.clearWatch(watchId);
  }, [user, online]);

  /* --------------------------- Toggle online ---------------------- */
  const toggleOnline = useCallback(async () => {
    if (!user || !profile) return;

    setSavingOnline(true);
    setError("");
    setSuccess("");

    try {
      const nextOnline = !online;
      const currentCity = cityRef.current;
      let detectedCity = currentCity;
      let firstGps = {};

      if (nextOnline && typeof navigator !== "undefined" && navigator.geolocation) {
        try {
          const pos = await new Promise((resolve, reject) => {
            navigator.geolocation.getCurrentPosition(resolve, reject, {
              enableHighAccuracy: true,
              maximumAge: 8000,
              timeout: 10000,
            });
          });
          const gpsPoint = buildGpsPointFromPosition(pos);
          const detected = getNearestCityFromPoint(gpsPoint);
          if (detected?.cityKey) {
            detectedCity = detected.cityKey;
            setCity(detectedCity);
            saveDetectedCityLocal(detectedCity);
            saveDetectedCity({ db, ref, update, uid: user.uid, cityKey: detectedCity }).catch(() => {});
          }
          if (gpsPoint) {
            firstGps = {
              lat: gpsPoint.lat,
              lng: gpsPoint.lng,
              heading: gpsPoint.heading,
              city: detectedCity,
            };
          }
        } catch (gpsError) {
          throw new Error("Your location is required to go online. Allow GPS permission and try again.");
        }
        if (!Number.isFinite(firstGps.lat) || !Number.isFinite(firstGps.lng)) {
          throw new Error("We could not obtain your location. Check GPS and try again.");
        }
      }

      // If city changed, close old node first.
      if (detectedCity !== currentCity) {
        try {
          await update(ref(db, `driversOnline/${currentCity}/${user.uid}`), {
            online: false,
            lastSeen: Date.now(),
          });
        } catch {}
      }

      await update(ref(db, `driversOnline/${detectedCity}/${user.uid}`), {
        driverId: user.uid,
        name: profile.fullName || "Driver",
        phone: profile.phone || "",
        carName: profile.carName || "",
        plateNumber: profile.plateNumber || "",
        driverPhotoUrl: profile.photoUrl || profile.profilePhotoUrl || "",
        city: detectedCity,
        online: nextOnline,
        ...firstGps,
        updatedAt: Date.now(),
        lastSeen: Date.now(),
      });

      setOnline(nextOnline);
      setCompletedTrip(null); // leaving completed view when toggling online
      setSuccess(
        nextOnline
          ? `You are online in ${cityLabel(detectedCity)}. Requests will appear from that city.`
          : "You are offline."
      );
    } catch (err) {
      console.error("[DriverPage] toggleOnline failed:", err);
      setError(err?.message || "Failed to update online status.");
    } finally {
      setSavingOnline(false);
    }
  }, [user, profile, online]);

  /* -------------------- Create trip from request ------------------ */
  const createTripFromRequest = useCallback(
    async (requestItem, agreedPrice) => {
      const actionCity = cityRef.current;
      // Do not accept a request that has already been matched or cancelled.
      // A server-side rules check is still required for an adversarial client.
      const requestNode = ref(db, `rideRequests/${actionCity}/${requestItem.id}`);
      const freshSnap = await get(requestNode);
      const fresh = freshSnap.val() || {};
      if (!freshSnap.exists() || !isOpenRideRequest(fresh, actionCity, requestItem.id) ||
          fresh.riderId !== requestItem.riderId || fresh.riderId === user.uid ||
          fresh.offerPrice !== Number(agreedPrice)) {
        throw new Error("Request is no longer available.");
      }

      const tripRef = push(ref(db, "activeTrips"));
      const tripId = tripRef.key;
      const now = Date.now();
      const otp = String(Math.floor(100000 + Math.random() * 900000));

      let liveDriver = { lat: null, lng: null, heading: null, updatedAt: now };
      try {
        const onlineSnap = await get(
          ref(db, `driversOnline/${actionCity}/${user.uid}`)
        );
        const onlineData = onlineSnap.val() || {};
        if (
          Number.isFinite(Number(onlineData.lat)) &&
          Number.isFinite(Number(onlineData.lng))
        ) {
          liveDriver = {
            lat: Number(onlineData.lat),
            lng: Number(onlineData.lng),
            heading:
              typeof onlineData.heading === "number"
                ? onlineData.heading
                : null,
            updatedAt: onlineData.lastSeen || now,
          };
        }
      } catch {}

      const payload = {
        tripId,
        requestId: requestItem.id,
        city: fresh.city || actionCity,
        riderId: fresh.riderId,
        riderName: fresh.riderName || "Rider",
        riderPhone: fresh.riderPhone || "",
        riderPhotoUrl: fresh.riderPhotoUrl || "",
        driverId: user.uid,
        driverName: profile.fullName || "Driver",
        driverPhone: profile.phone || "",
        driverPhotoUrl: profile.photoUrl || profile.profilePhotoUrl || "",
        carName: profile.carName || "",
        plateNumber: profile.plateNumber || "",
        pickupName: fresh.pickupName || requestItem.pickupName || "",
        pickupLat: fresh.pickupLat ?? requestItem.pickupLat ?? null,
        pickupLng: fresh.pickupLng ?? requestItem.pickupLng ?? null,
        dropoffName: fresh.dropoffName || requestItem.dropoffName || "",
        dropoffLat: fresh.dropoffLat ?? requestItem.dropoffLat ?? null,
        dropoffLng: fresh.dropoffLng ?? requestItem.dropoffLng ?? null,
        distanceText: fresh.distanceText || "",
        distanceMeters: fresh.distanceMeters || null,
        durationText: fresh.durationText || "",
        durationSeconds: fresh.durationSeconds || null,
        routeSource: fresh.routeSource || "manual",
        mapsUrl:
          fresh.mapsUrl ||
          googleMapsDirectionsUrl({
            origin: fresh.pickupName || requestItem.pickupName || "",
            destination: fresh.dropoffName || requestItem.dropoffName || "",
            city: actionCity,
          }),
        agreedPrice: Number(agreedPrice || fresh.offerPrice || 0),
        people: Number(fresh.people || requestItem.people || 1),
        notes: fresh.notes || "",
        preferredPayment: fresh.preferredPayment || "cash",
        rideMode: fresh.rideMode || "standard",
        otp,
        status: "accepted",
        createdAt: now,
        updatedAt: now,
        driverLive: liveDriver,
        riderLive: null,
      };

      if (cityRef.current !== actionCity || activeTripIdRef.current) {
        throw new Error("Your ride availability changed. Please try again.");
      }

      // Atomic claim prevents two drivers from accepting the same ride.
      const claim = await runTransaction(requestNode, (current) => claimRideRequest(current, {
        city: payload.city, id: requestItem.id, riderId: fresh.riderId, driverId: user.uid,
        tripId, agreedPrice: payload.agreedPrice, expectedFare: fresh.offerPrice,
      }), { applyLocally: false });
      if (!claim.committed) throw new Error("Another driver already accepted this ride.");
      try {
        await set(tripRef, payload);
      } catch (error) {
        // Only undo our own claim if trip creation fails.
        const saved = await get(tripRef).catch(() => null);
        if (!saved) throw error; // uncertain write: never release a potentially successful claim
        if (!saved.exists()) {
          await runTransaction(requestNode, (current) => rollbackRideClaim(current, tripId),
            { applyLocally: false }).catch(() => {});
          throw error;
        }
        if (saved.val()?.driverId !== user.uid || saved.val()?.requestId !== requestItem.id) throw error;
      }

      queueNexrideEvent({
        type: nexrideNotificationTypes.REQUEST_ACCEPTED,
        city: payload.city,
        targetUid: requestItem.riderId,
        title: "Driver accepted your ride",
        message: `${profile.fullName || "Your driver"} accepted your $${money(payload.agreedPrice)} ride request.`,
        url: "/rider",
        data: { tripId, requestId: requestItem.id, driverId: user.uid },
      }).catch(() => {});

      activeTripIdRef.current = tripId;
      setActiveTrip({ id: tripId, ...payload });
      return payload;
    },
    [user, profile]
  );

  /* ------------------------- Accept request ---------------------- */
  const acceptRequest = useCallback(
    async (requestItem) => {
      if (!user || !profile || !online || activeTripIdRef.current || rideActionRef.current ||
          !requestItem?.id || !requestFeedConnected || !isOpenRideRequest(requestItem, cityRef.current, requestItem.id)) return;

      rideActionRef.current = true;
      setWorkingRequestId(requestItem.id);
      setError("");
      setSuccess("");

      try {
        const trip = await createTripFromRequest(requestItem, requestItem.offerPrice);
        speakNexrideStage("accepted", "driver", trip, { force: true });
        setSuccess("Ride accepted. Head to pickup and verify OTP.");
      } catch (err) {
        console.error("[DriverPage] accept failed:", err);
        setError(err?.message || "Failed to accept request.");
      } finally {
        rideActionRef.current = false;
        setWorkingRequestId("");
      }
    },
    [user, profile, online, createTripFromRequest, requestFeedConnected]
  );

  /* ------------------------ Open negotiate ----------------------- */
  const openNegotiate = useCallback((requestItem) => {
    if (!online || !requestFeedConnected || activeTripIdRef.current || rideActionRef.current ||
        !isOpenRideRequest(requestItem, cityRef.current, requestItem?.id)) return;
    setNegotiatingFor(requestItem);
    setProposedPrice(String(requestItem.offerPrice || ""));
    setProposedMessage("");
    setError("");
    setSuccess("");
  }, [online, requestFeedConnected]);

  /* ------------------------ Send negotiation --------------------- */
  const sendNegotiation = useCallback(async () => {
    if (!user || !profile || !online || activeTripIdRef.current || rideActionRef.current ||
        !negotiatingFor?.id || !requestFeedConnected) return;
    const actionCity = cityRef.current;

    const priceNumber = Number(proposedPrice);
    if (!Number.isFinite(priceNumber) || priceNumber <= 0) {
      setError("Enter a valid counter price.");
      return;
    }

    rideActionRef.current = true;
    setSendingOffer(true);
    setError("");
    setSuccess("");

    try {
      const reqRef = ref(db, `rideRequests/${actionCity}/${negotiatingFor.id}`);
      const fresh = (await get(reqRef)).val();
      if (!isOpenRideRequest(fresh, actionCity, negotiatingFor.id) || fresh.riderId !== negotiatingFor.riderId) {
        setNegotiatingFor(null);
        throw new Error("This ride is no longer available.");
      }
      if (cityRef.current !== actionCity || activeTripIdRef.current) throw new Error("Ride availability changed. Please try again.");
      const offerRef = push(ref(db, `rideOffers/${negotiatingFor.id}`));
      await set(offerRef, {
        id: offerRef.key,
        requestId: negotiatingFor.id,
        city: actionCity,
        driverId: user.uid,
        driverName: profile.fullName || "Driver",
        driverPhone: profile.phone || "",
        carName: profile.carName || "",
        plateNumber: profile.plateNumber || "",
        driverPhotoUrl: profile.photoUrl || profile.profilePhotoUrl || "",
        proposedPrice: priceNumber,
        originalPrice: Number(fresh.offerPrice),
        message: proposedMessage.trim(),
        status: "pending",
        createdAt: Date.now(),
      });

      // Atomic increment of offersCount
      const countResult = await runTransaction(reqRef, (current) => {
        if (!isOpenRideRequest(current, actionCity, negotiatingFor.id)) return;
        return { ...current, offersCount: Number(current.offersCount || 0) + 1, updatedAt: Date.now() };
      }, { applyLocally: false });

      if (!countResult.committed) throw new Error("This ride is no longer available.");

      queueNexrideEvent({
        type: nexrideNotificationTypes.OFFER_SENT,
        city: actionCity,
        targetUid: negotiatingFor.riderId,
        title: "New driver offer",
        message: `${profile.fullName || "A driver"} sent a $${money(priceNumber)} offer for your ride.`,
        url: "/rider",
        data: {
          requestId: negotiatingFor.id,
          offerId: offerRef.key,
          driverId: user.uid,
          proposedPrice: priceNumber,
        },
      }).catch(() => {});

      speakNexrideStage(
        "offer_sent",
        "driver",
        { ...negotiatingFor, driverName: profile.fullName || "Driver" },
        { force: true }
      );

      setSuccess("Offer sent to rider.");
      setNegotiatingFor(null);
      setProposedPrice("");
      setProposedMessage("");
    } catch (err) {
      console.error("[DriverPage] send offer failed:", err);
      setError(err?.message || "Failed to send offer.");
    } finally {
      rideActionRef.current = false;
      setSendingOffer(false);
    }
  }, [user, profile, online, negotiatingFor, proposedPrice, proposedMessage, requestFeedConnected]);

  /* ---------------------- Trip callbacks ------------------------- */
  const handleTripUpdated = useCallback((trip) => setActiveTrip(trip), []);

  const handleTripCompleted = useCallback((trip) => {
    setCompletedTrip(trip);
    setActiveTrip(null);
    lastActiveTripIdRef.current = "";
  }, []);

  /* ---------------------------- Logout --------------------------- */
  const handleLogout = useCallback(async () => {
    try {
      if (user && cityRef.current) {
        await update(ref(db, `driversOnline/${cityRef.current}/${user.uid}`), {
          online: false,
          lastSeen: Date.now(),
        });
      }
      // Clear session markers so next driver doesn't inherit them
      viewedIdsRef.current = new Set();
      lastActiveTripIdRef.current = "";
      await logoutZone();
      router.push("/login");
    } catch (err) {
      console.error("[DriverPage] logout failed:", err);
      setError("Failed to logout.");
    }
  }, [user, router]);

  /* ---------------------------- Loader --------------------------- */
  if (!authReady || loadingProfile) {
    return (
      <MobileShell>
        <div className="nx-center-loader">
          <ActionCard>
            <h2 className="nx-sheet-title">Loading driver map...</h2>
            <p className="nx-sheet-copy">
              Preparing the NEXRIDE request marketplace.
            </p>
          </ActionCard>
        </div>
      </MobileShell>
    );
  }

  /* ---------------------------- Render --------------------------- */
  return (
    <MobileShell className="nx-ride-workspace" decorators={false}>
      <DriverMap
        mode={mode}
        city={cityKey}
        activeTrip={activeTrip}
        completedTrip={completedTrip}
        requests={visibleRequests}
        driverPhotoUrl={profile?.photoUrl || profile?.profilePhotoUrl || ""}
        selfLocation={selfLocation}
        boundsBottomPadding={92}
        onRouteInfoChange={setLiveRouteInfo}
      />

      <FloatingTopBar
        title="NEXRIDE"
        subtitle={`${profile?.fullName || "Driver"} • ${cityLabel(cityKey)}`}
        avatarUrl={profile?.photoUrl || profile?.profilePhotoUrl || ""}
        role="driver"
        userEmail={user?.email || ""}
        userPhone={profile?.phone || ""}
        onLogout={handleLogout}
      />

      <BottomSheet
        expandedHeight={mode === "offline" ? "min(300px, 48dvh)" : "53dvh"}
        collapsedHeight="calc(58px + env(safe-area-inset-bottom))"
        stateKey={mode}
        title={mode === "trip" ? "trip controls" : "driver panel"}
      >
        {error ? <div className="nx-alert-error">{error}</div> : null}
        {success ? <div className="nx-alert-success">{success}</div> : null}

        {(mode === "offline" || mode === "queue") && (
          <div className="nx-stack">
            <ActionCard className="nx-driver-command">
              <div>
                <h2 className="nx-sheet-title">
                  {online ? "You are online" : "Go online to receive rides"}
                </h2>
                <p className="nx-sheet-copy">
                  {profile?.carName || "Your car"}{" "}
                  {profile?.plateNumber ? `• ${profile.plateNumber}` : ""}
                </p>
              </div>
              <div className={online ? "nx-online-pill on" : "nx-online-pill"}>
                {online ? "ONLINE" : "OFFLINE"}
              </div>
            </ActionCard>

            <PremiumButton
              onClick={toggleOnline}
              disabled={savingOnline || !!workingRequestId || sendingOffer}
              variant={online ? "secondary" : "primary"}
            >
              {savingOnline
                ? "Saving..."
                : online
                ? "Go offline"
                : "Go online"}
            </PremiumButton>
          </div>
        )}

        {mode === "queue" && (
          <div className="nx-stack nx-driver-list">
            <div className="nx-sheet-head compact">
              <div>
                <h2 className="nx-sheet-title">Nearby requests</h2>
              </div>
              <div className="nx-price-badge">{visibleRequests.length}</div>
            </div>

            {!requestFeedConnected ? (
              <ActionCard>
                <h3 className="nx-card-title">{requestFeedError ? "Unable to load rides" : "Connecting to live requests"}</h3>
                <p className="nx-sheet-copy">{requestFeedError ? "Check your connection or reopen NEXRIDE." : "Waiting for a live connection. Cached requests are hidden."}</p>
              </ActionCard>
            ) : visibleRequests.length === 0 ? (
              <ActionCard>
                <h3 className="nx-card-title">No open rides yet</h3>
                <p className="nx-sheet-copy">New requests will appear here and on your map.</p>
              </ActionCard>
            ) : (
              visibleRequests.map((item) => (
                <ActionCard
                  key={item.id}
                  className="nx-driver-request-card"
                >
                  <div className="nx-offer-top">
                    <div className="nx-driver-avatar">
                      ${money(item.offerPrice)}
                    </div>
                    <div className="nx-offer-mid">
                      <h3 className="nx-card-title">
                        {item.pickupName || "Pickup"} →{" "}
                        {item.dropoffName || "Destination"}
                      </h3>
                      <p className="nx-sheet-copy">
                        {item.riderName || "Rider"} • {item.people || 1}{" "}
                        passenger{Number(item.people || 1) === 1 ? "" : "s"}
                      </p>
                    </div>
                    <div className="nx-status-pill">open</div>
                  </div>

                  <div className="nx-map-metrics nx-request-metrics">
                    <span>{item.distanceText || "—"}</span>
                    <span>{item.durationText || "—"}</span>
                    <span>{item.preferredPayment || "cash"}</span>
                    {item.mapsUrl ? (
                      <a href={item.mapsUrl} target="_blank" rel="noreferrer">
                        Map
                      </a>
                    ) : null}
                  </div>

                  {item.notes ? (
                    <p className="nx-offer-message">{item.notes}</p>
                  ) : null}

                  {negotiatingFor?.id === item.id ? (
                    <div className="nx-stack">
                      <div className="nx-field-grid two">
                        <label className="nx-field">
                          <span>Your price</span>
                          <input
                            className="nx-input"
                            type="number"
                            min="1"
                            step="0.50"
                            value={proposedPrice}
                            onChange={(e) => setProposedPrice(e.target.value)}
                          />
                        </label>
                        <label className="nx-field">
                          <span>Original</span>
                          <input
                            className="nx-input"
                            type="text"
                            readOnly
                            value={`$${money(item.offerPrice)}`}
                          />
                        </label>
                      </div>
                      <textarea
                        className="nx-input"
                        rows={2}
                        placeholder="Message to rider"
                        value={proposedMessage}
                        onChange={(e) => setProposedMessage(e.target.value)}
                      />
                      <div className="nx-button-grid two">
                        <PremiumButton
                          onClick={sendNegotiation}
                          disabled={sendingOffer || !!workingRequestId}
                          loading={sendingOffer}
                        >
                          Send offer
                        </PremiumButton>
                        <PremiumButton
                          variant="ghost"
                          onClick={() => setNegotiatingFor(null)}
                          disabled={sendingOffer}
                        >
                          Cancel
                        </PremiumButton>
                      </div>
                    </div>
                  ) : (
                    <div className="nx-button-grid two">
                      <PremiumButton
                        onClick={() => acceptRequest(item)}
                        disabled={!!workingRequestId || sendingOffer}
                        loading={workingRequestId === item.id}
                      >
                        {`Accept $${money(item.offerPrice)}`}
                      </PremiumButton>
                      <PremiumButton
                        variant="secondary"
                        disabled={!!workingRequestId || sendingOffer}
                        onClick={() => openNegotiate(item)}
                      >
                        Counter offer
                      </PremiumButton>
                    </div>
                  )}
                </ActionCard>
              ))
            )}
          </div>
        )}

        {mode === "trip" && (
          <DriverTripControls
            trip={activeTrip}
            liveRouteInfo={liveRouteInfo}
            onTripUpdated={handleTripUpdated}
            onTripCompleted={handleTripCompleted}
          />
        )}

        {mode === "completed" && (
          <div className="nx-stack">
            <ActionCard className="nx-complete-card">
              <div className="nx-complete-icon">✓</div>
              <h2 className="nx-sheet-title">Trip completed</h2>
              <p className="nx-sheet-copy">
                You completed the ride. Go online again to receive more
                requests.
              </p>
            </ActionCard>
            <PremiumButton onClick={() => setCompletedTrip(null)}>
              Back to requests
            </PremiumButton>
          </div>
        )}
      </BottomSheet>
    </MobileShell>
  );
}
