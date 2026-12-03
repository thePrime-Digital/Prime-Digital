"use strict";

const assert = require("node:assert/strict");

const {
  classifyDiscoveryCandidate,
  classifyDiscoveryBatch,
} = require("../lib/jobs/phase2-discovery-classifier.cjs");

const cases = [
  ["US-01", "New York, United States", "US"],
  ["US-02", "Remote - USA", "US"],
  ["IE-01", "Dublin, Ireland", "IE"],
  ["NL-01", "Amsterdam, Netherlands", "NL"],
  ["FR-01", "Paris, France", "FR"],
  ["JP-01", "Tokyo, Japan", "JP"],
  ["SA-01", "Riyadh, Saudi Arabia", "SA"],
  ["QA-01", "Doha, Qatar", "QA"],
  ["MY-01", "Kuala Lumpur, Malaysia", "MY"],
  ["NZ-01", "Auckland, New Zealand", "NZ"],

  ["OLD-01", "Mumbai, India", "IN"],
  ["OLD-02", "Dubai, UAE", "AE"],
  ["OLD-03", "Singapore", "SG"],
  ["OLD-04", "London, United Kingdom", "GB"],
  ["OLD-05", "Berlin, Germany", "DE"],
  ["OLD-06", "Toronto, Canada", "CA"],
  ["OLD-07", "Sydney, Australia", "AU"],

  ["REV-01", "Remote - Global", null],
  ["REV-02", "APAC", null],
  ["REV-03", "EMEA", null],
  ["REV-04", "Worldwide", null],
  ["REV-05", "London", null],
  ["REV-06", "New York", null],
  ["REV-07", "Paris", null],
  ["REV-08", "London, UK; Paris, France", null],
  ["REV-09", "India and Philippines", null],
  ["REV-10", "United States; Unknown", null],
  ["REV-11", "", null],

  // Additional edge cases.
  ["EDGE-01", "Belfast, Northern Ireland", "GB"],
  ["EDGE-02", "France excluding Paris", null],
  ["EDGE-03", "Remote outside United States", null],
  ["EDGE-04", "United States or Canada", null],
  ["EDGE-05", "United States, Portugal", null],
  ["EDGE-06", "Remote anywhere in Europe", null],
  ["EDGE-07", "Paris, France / London", null],
  ["EDGE-08", "Remote - India except Mumbai", null],
  ["EDGE-09", "United States and Mexico", null],
  ["EDGE-10", "Ireland / United Kingdom", null],
  ["EDGE-11", "France; France", "FR"],
];

let passed = 0;
let failed = 0;

const failures = [];

for (const [id, location, expected] of cases) {
  const input = {
    id,
    title: "Test Vacancy",
    company: "Test Employer",
    location,
    source: "greenhouse",
    sourceId: "greenhouse:test:" + id,
    sourceJobId: id,
    officialUrl: "https://example.com/jobs/" + id,
  };

  const result = classifyDiscoveryCandidate(input);

  try {
    assert.equal(result.candidate.countryCode, expected);

    assert.equal(
      result.candidate.locationReviewStatus,
      expected === null ? "needs-review" : "verified"
    );

    assert.equal(
      result.eligibleForFurtherVerification,
      expected !== null
    );

    assert.equal(
      result.candidate.publicationStatus,
      "not-published"
    );

    assert.equal(
      result.candidate.sourceId,
      input.sourceId
    );

    assert.equal(
      result.candidate.sourceJobId,
      input.sourceJobId
    );

    assert.equal(
      result.candidate.officialUrl,
      input.officialUrl
    );

    assert.equal(
      input.publicationStatus,
      undefined
    );

    console.log(
      "PASS:", id,
      location || "(empty)",
      "=>", expected ?? "REVIEW"
    );

    passed++;

  } catch (error) {
    console.log(
      "FAIL:", id,
      location,
      "| Expected:", expected ?? "REVIEW",
      "| Actual:", result.candidate.countryCode ?? "REVIEW"
    );

    failures.push({
      id,
      location,
      expected,
      actual: result.candidate.countryCode,
      classification: result.candidate.classification,
      error: error.message,
    });

    failed++;
  }
}

// Verify country conflict handling.

const conflict = classifyDiscoveryCandidate({
  id: "CONFLICT-01",
  location: "Tokyo, Japan",
  countryCode: "US",
});

assert.equal(conflict.candidate.countryCode, null);
assert.equal(conflict.eligibleForFurtherVerification, false);
assert.equal(conflict.candidate.publicationStatus, "not-published");

console.log("PASS: Source-country conflict protection");

// Verify empty batch handling.

const empty = classifyDiscoveryBatch([]);

assert.equal(empty.summary.input, 0);
assert.equal(empty.summary.candidates, 0);
assert.equal(empty.summary.manualReview, 0);

console.log("PASS: Empty batch handling");

// Verify invalid input handling.

assert.throws(() => classifyDiscoveryCandidate(null));
assert.throws(() => classifyDiscoveryBatch(null));

console.log("PASS: Invalid input protection");

console.log("\n===== SAFETY TEST SUMMARY =====");

console.table({
  locationCases: cases.length,
  passed,
  failed,
  additionalChecks: 3,
  databaseWrites: 0,
  jobsPublished: 0,
});

if (failures.length) {
  console.log("\nCASES REQUIRING CORRECTION:");
  console.table(failures);

  process.exitCode = 1;
} else {
  console.log("\nALL ADVANCED SAFETY TESTS PASSED");
}