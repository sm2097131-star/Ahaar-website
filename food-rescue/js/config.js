// Central policy configuration. Every number here is a *design choice* (D) unless the comment says
// it comes from a regulation. They are editable in the Ops console (Policy tab) and covered by tests.

export const BRAND = {
  name: 'Ahaar',
  tagline: 'Safe surplus food, delivered to verified hubs',
  note: 'All businesses, hubs, people and numbers in this prototype are fictional.',
};

export const CITY = { name: 'Pune (demo cluster)', center: { lat: 18.5204, lng: 73.8567 } };

export const CFG = {
  tz: 'Asia/Kolkata',

  dispatch: {
    offerTimeoutSec: 120, // brief: reassign if no accept within 2 minutes
    topKNormal: 1, // brief: sequential queue (one offer at a time)
    topKCritical: 3, // safety improvement: widen to a wave when the window is tight
    criticalWindowMin: 60,
    maxOffersBeforeFallback: 3,
    paidFallbackAfterMin: 15,
    departGraceMin: 6, // accepted but not departed
    lateArrivalGraceMin: 10, // beyond ETA x1.5
    handlingMin: 8, // time at the donor door
    roadFactor: 1.35, // straight line -> road distance
    defaultSpeedKmph: 24,
    aggregatorResponseSec: 150, // simulated paid-fleet API response time
    geofenceM: 150,
  },

  safety: {
    // FoSTaC / FSSAI: danger zone 5-60 C, hot holding >= 60 C, cold holding <= 5 C (Schedule I: fridges < 7 C)
    hotMinC: 60,
    coldAcceptMaxC: 5,
    coldConditionalMaxC: 7, // brief allows <= 7 C: we accept it only with a short transit window
    coldConditionalTransitMin: 60,
    coldDeliverWithinMin: 120, // chilled food: reach the hub within this long of the pickup deadline
    // Cumulative time in the danger zone before the consume-by deadline (brief: 2 h)
    dzLimitMin: 120,
    dzLimitHotAmbientMin: 90, // tighter when air >= hotAmbientC (Indian summers)
    hotAmbientC: 30,
    serveBufferMin: 30, // the food must be at the hub this long before consume-by
    minViableWindowMin: 20, // refuse a listing that cannot realistically be delivered
    hotMaxAgeMin: 240, // FSSAI Save Food Share Food guidance: hot food eaten within ~4 h
    coldMaxAgeH: 24,
    mediumMaxAgeH: 6,
    minShelfLifeH: 24, // packaged food must have at least this long to use-by when listed
    reheatCoreC: 74,
    expectedDropPerHourInsulatedC: 10,
    expectedDropPerHourBareC: 30,
    photoMaxAgeSec: 180,
    tempOutlierDeltaC: 15,
  },

  reliability: { donorReviewBelow: 40, courierBanBelow: 20, flagsBeforeBan: 3, donorStrikesSuspend: 2, donorStrikesBlacklist: 3 },
  otp: { maxAttempts: 3 },
  qr: { slotSec: 60 },
  payout: { paidBaseInr: 60, paidPerKmInr: 9, volunteerCredits: 10, ngoCredits: 0 },
  billing: { subscriptionInrPerSiteMonth: 12000, depositPerContainerInr: 500, csrPoolInr: 200000, csrPerKmInr: 9 },
  flags: { resaleChannel: false }, // resale needs separate licensing/e-commerce review; off by default
};
