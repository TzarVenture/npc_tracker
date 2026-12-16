import { Offer } from "./src/types";
import { normalizeCountryCode } from "./src/utils/countries";

export type TrafficStatus = "passed" | "filtered" | "capped" | "blocked";

export interface TrafficEvaluationInput {
  offer: Offer;
  ip: string;
  country: string;
  city: string;
  device: string;
  os: string;
  browser: string;
  isp: string;
  userAgent: string;
  nowIso?: string;
}

export interface TrafficEvaluationDeps {
  globalTrackingActive: boolean;
  blacklist: string[];
  isBot: (ua: string) => boolean;
  hasRecentClickFromIp: (offerId: string, ip: string, windowMinutes: number) => boolean;
  getClicksHourlyCount: (offerId: string) => number;
  getClicksTodayCount: (offerId: string) => number;
}

export interface TrafficEvaluationResult {
  status: TrafficStatus;
  filterReason: string;
}

/**
 * Evaluates all campaign status, schedule, protection, targeting, and cap rules sequentially.
 * Each rule returns immediately only when violated so passing one rule (e.g. geo) never skips later rules (e.g. caps).
 */
export function evaluateTrafficRules(
  input: TrafficEvaluationInput,
  deps: TrafficEvaluationDeps
): TrafficEvaluationResult {
  const { offer, ip, country, city, device, os, browser, isp, userAgent } = input;
  const nowIso = input.nowIso || new Date().toISOString();

  if (!deps.globalTrackingActive) {
    return { status: "filtered", filterReason: "Global Tracking Suspended" };
  }
  if (offer.status !== "active") {
    return { status: "filtered", filterReason: "Campaign Paused" };
  }
  if (offer.startDate && nowIso < offer.startDate) {
    return { status: "filtered", filterReason: `Campaign Schedule Pending (Starts ${offer.startDate})` };
  }
  if (offer.endDate && nowIso > offer.endDate) {
    return { status: "filtered", filterReason: `Campaign Schedule Expired (Ended ${offer.endDate})` };
  }
  if (deps.blacklist.includes(ip)) {
    return { status: "blocked", filterReason: "IP Blacklisted" };
  }
  if (offer.blockBots && deps.isBot(userAgent)) {
    return { status: "blocked", filterReason: "Bot Signature Detected" };
  }
  if (
    offer.duplicateWindowMinutes &&
    offer.duplicateWindowMinutes > 0 &&
    deps.hasRecentClickFromIp(offer._id, ip, offer.duplicateWindowMinutes)
  ) {
    return { status: "filtered", filterReason: `Duplicate Click Window Active (${offer.duplicateWindowMinutes} mins)` };
  }

  if (offer.geoTargeting && offer.geoTargeting.length > 0) {
    const allowedGeos = offer.geoTargeting.map(normalizeCountryCode).filter(Boolean);
    if (allowedGeos.length > 0 && !allowedGeos.includes(country)) {
      return { status: "filtered", filterReason: `Country Restricted (Allowed: ${allowedGeos.join(", ")})` };
    }
  }

  if (
    offer.cityTargeting &&
    offer.cityTargeting.length > 0 &&
    !offer.cityTargeting.includes((city || "").toUpperCase())
  ) {
    return { status: "filtered", filterReason: `City Restricted (Allowed: ${offer.cityTargeting.join(", ")})` };
  }

  if (
    offer.browserTargeting &&
    offer.browserTargeting.length > 0 &&
    !offer.browserTargeting.includes((browser || "").toUpperCase())
  ) {
    return { status: "filtered", filterReason: `Browser Restricted (Allowed: ${offer.browserTargeting.join(", ")})` };
  }

  if (
    offer.ispTargeting &&
    offer.ispTargeting.length > 0 &&
    !offer.ispTargeting.includes((isp || "").toUpperCase())
  ) {
    return { status: "filtered", filterReason: `ISP Restricted (Allowed: ${offer.ispTargeting.join(", ")})` };
  }

  if (offer.deviceType && offer.deviceType !== "All" && offer.deviceType !== device) {
    return { status: "filtered", filterReason: `Device Restricted (Allowed: ${offer.deviceType})` };
  }

  if (offer.osType && offer.osType !== "All" && offer.osType !== os) {
    return { status: "filtered", filterReason: `OS Restricted (Allowed: ${offer.osType})` };
  }

  if (offer.hourlyCap && offer.hourlyCap > 0 && deps.getClicksHourlyCount(offer._id) >= offer.hourlyCap) {
    return { status: "capped", filterReason: "Hourly Click Cap Reached" };
  }

  if (offer.dailyCap && offer.dailyCap > 0 && deps.getClicksTodayCount(offer._id) >= offer.dailyCap) {
    return { status: "capped", filterReason: "Daily Click Cap Reached" };
  }

  return { status: "passed", filterReason: "" };
}
