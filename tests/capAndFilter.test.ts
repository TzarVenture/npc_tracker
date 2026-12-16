import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateTrafficRules } from "../trafficFilter";
import { Offer } from "../src/types";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "clicks-tracker-test-"));
const tempDbPath = path.join(tempDir, "test-tracker.sqlite");

let dbMod: typeof import("../db");

function makeOffer(overrides: Partial<Offer> = {}): Offer {
  return {
    _id: "off-test-1",
    name: "watson hk",
    destinationUrl: "https://clk.omgt6.com/?PID=40388&AID=2360091",
    fallbackUrl: "https://www.watsons.com.hk",
    payout: 4.5,
    revenue: 12,
    geoTargeting: [],
    cityTargeting: [],
    deviceType: "All",
    osType: "All",
    browserTargeting: [],
    ispTargeting: [],
    dailyCap: 2800,
    hourlyCap: 0,
    duplicateWindowMinutes: 0,
    events: [],
    actionOnFilter: "redirect",
    blockBots: true,
    triggerDelayMs: 0,
    triggerIntervalMs: 0,
    triggerRepeatCount: 0,
    frequencyCap: "unlimited",
    targetPages: [],
    status: "active",
    clickCount: 0,
    totalConversions: 0,
    conversionRate: 0,
    createdAt: "2026-12-04T08:50:42.485Z",
    ...overrides
  };
}

describe("Cap counting, timezone resets, and traffic rule evaluation", () => {
  before(async () => {
    process.env.DB_PATH = tempDbPath;
    dbMod = await import("../db");
  });

  after(() => {
    try {
      dbMod?.closeDB();
    } catch {
      // Ignore if already closed
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("computes exact UTC bounds for Asia/Kolkata local day and midnight reset", () => {
    const beforeIstMidnight = new Date("2026-12-16T18:29:59.000Z"); // 2026-12-16 23:59:59 IST
    const dayBefore = dbMod.getUtcRangeForLocalDay(beforeIstMidnight, "Asia/Kolkata");
    assert.equal(dayBefore.startIso, "2026-12-15T18:30:00.000Z");
    assert.equal(dayBefore.endIso, "2026-12-16T18:30:00.000Z");

    const atIstMidnight = new Date("2026-12-16T18:30:00.000Z"); // 2026-12-17 00:00:00 IST
    const dayAfter = dbMod.getUtcRangeForLocalDay(atIstMidnight, "Asia/Kolkata");
    assert.equal(dayAfter.startIso, "2026-12-16T18:30:00.000Z");
    assert.equal(dayAfter.endIso, "2026-12-17T18:30:00.000Z");
  });

  it("computes exact UTC bounds for Asia/Kolkata half-hour offset hours", () => {
    const now = new Date("2026-12-16T13:57:04.633Z"); // 19:27:04 IST
    const hourRange = dbMod.getUtcRangeForLocalHour(now, "Asia/Kolkata");
    assert.equal(hourRange.startIso, "2026-12-16T13:30:00.000Z");
    assert.equal(hourRange.endIso, "2026-12-16T14:30:00.000Z");
  });

  it("handles DST transitions accurately in IANA timezones", () => {
    // 2026-03-08 is US spring-forward day (23-hour day in America/New_York)
    const dstDay = new Date("2026-03-08T15:00:00.000Z");
    const range = dbMod.getUtcRangeForLocalDay(dstDay, "America/New_York");
    assert.equal(range.startIso, "2026-03-08T05:00:00.000Z");
    assert.equal(range.endIso, "2026-03-09T04:00:00.000Z");
  });

  it("falls back cleanly when given an invalid CAP_TIMEZONE", () => {
    assert.equal(dbMod.resolveCapTimeZone("Invalid/Zone"), "Asia/Kolkata");
  });

  it("counts only passed clicks within the local day and hour windows", () => {
    const offerId = "off-cap-test";
    const baseClick = {
      offerId,
      sessionId: "sess-1",
      pubId: "pub1",
      subId1: "",
      subId2: "",
      ip: "1.2.3.4",
      country: "HK",
      city: "Hong Kong",
      device: "Mobile",
      os: "iOS",
      browser: "Safari",
      isp: "Unknown",
      userAgent: "Mozilla/5.0",
      revenue: 12
    };

    // Before IST midnight (2026-12-15 18:20 UTC = 23:50 IST Dec 15 -> previous IST day)
    dbMod.recordClick({ ...baseClick, _id: "c-prev-day", status: "passed", filterReason: "", timestamp: "2026-12-15T18:20:00.000Z" });

    // Inside IST Dec 16 (2026-12-15 18:35 UTC = 00:05 IST Dec 16)
    dbMod.recordClick({ ...baseClick, _id: "c-passed-1", status: "passed", filterReason: "", timestamp: "2026-12-15T18:35:00.000Z" });
    dbMod.recordClick({ ...baseClick, _id: "c-passed-2", status: "passed", filterReason: "", timestamp: "2026-12-16T13:40:00.000Z" });

    // Non-passed clicks on IST Dec 16 must NOT consume cap
    dbMod.recordClick({ ...baseClick, _id: "c-blocked", status: "blocked", filterReason: "Bot Signature Detected", revenue: 0, timestamp: "2026-12-16T13:45:00.000Z" });
    dbMod.recordClick({ ...baseClick, _id: "c-filtered", status: "filtered", filterReason: "Geo Restricted", revenue: 0, timestamp: "2026-12-16T13:46:00.000Z" });
    dbMod.recordClick({ ...baseClick, _id: "c-capped", status: "capped", filterReason: "Daily Click Cap Reached", revenue: 0, timestamp: "2026-12-16T13:47:00.000Z" });

    const checkAt = new Date("2026-12-16T13:57:00.000Z"); // 19:27 IST Dec 16
    assert.equal(dbMod.getClicksTodayCount(offerId, checkAt, "Asia/Kolkata"), 2);
    assert.equal(dbMod.getClicksHourlyCount(offerId, checkAt, "Asia/Kolkata"), 1);

    // After IST midnight (2026-12-16 18:31 UTC = 00:01 IST Dec 17) daily cap resets to 0
    const nextIstDay = new Date("2026-12-16T18:31:00.000Z");
    assert.equal(dbMod.getClicksTodayCount(offerId, nextIstDay, "Asia/Kolkata"), 0);
  });

  it("enforces device and cap rules even when geoTargeting passes", () => {
    const offer = makeOffer({
      geoTargeting: ["HK"],
      deviceType: "Mobile",
      dailyCap: 10
    });

    const baseDeps = {
      globalTrackingActive: true,
      blacklist: [],
      isBot: () => false,
      hasRecentClickFromIp: () => false,
      getClicksHourlyCount: () => 0,
      getClicksTodayCount: () => 10
    };

    const deviceBlocked = evaluateTrafficRules(
      {
        offer,
        ip: "1.2.3.4",
        country: "HK",
        city: "Hong Kong",
        device: "Desktop",
        os: "Windows",
        browser: "Chrome",
        isp: "Unknown",
        userAgent: "Mozilla/5.0"
      },
      { ...baseDeps, getClicksTodayCount: () => 0 }
    );
    assert.equal(deviceBlocked.status, "filtered");
    assert.match(deviceBlocked.filterReason, /Device Restricted/);

    const capReached = evaluateTrafficRules(
      {
        offer,
        ip: "1.2.3.4",
        country: "HK",
        city: "Hong Kong",
        device: "Mobile",
        os: "iOS",
        browser: "Safari",
        isp: "Unknown",
        userAgent: "Mozilla/5.0"
      },
      baseDeps
    );
    assert.equal(capReached.status, "capped");
    assert.equal(capReached.filterReason, "Daily Click Cap Reached");
  });
});
