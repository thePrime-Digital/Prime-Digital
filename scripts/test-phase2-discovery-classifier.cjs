"use strict";

const assert = require("node:assert/strict");

const {
  classifyDiscoveryBatch,
} = require("../lib/jobs/phase2-discovery-classifier.cjs");

const jobs = [
  {
    id: "test-us",
    title: "Software Engineer",
    company: "Example Employer",
    location: "New York, United States",
    officialUrl: "https://example.com/jobs/1",
  },
  {
    id: "test-fr",
    title: "Data Analyst",
    company: "Example Employer",
    location: "Paris, France",
  },
  {
    id: "test-remote",
    title: "Remote Developer",
    company: "Example Employer",
    location: "Remote - United States",
  },
  {
    id: "test-multi",
    title: "Business Analyst",
    location: "London, UK; Paris, France",
  },
  {
    id: "test-global",
    title: "Designer",
    location: "Remote - Global",
  },
  {
    id: "test-conflict",
    title: "Engineer",
    location: "Dublin, Ireland",
    countryCode: "US",
  },
  {
    id: "test-unknown",
    title: "Consultant",
    location: "London",
  },
];

const result = classifyDiscoveryBatch(jobs);

assert.equal(result.summary.input, 7);
assert.equal(result.summary.candidates, 3);
assert.equal(result.summary.manualReview, 4);

assert.equal(result.candidates[0].countryCode, "US");
assert.equal(result.candidates[1].countryCode, "FR");
assert.equal(result.candidates[2].countryCode, "US");

for (const job of [
  ...result.candidates,
  ...result.manualReview,
]) {
  assert.equal(
    job.publicationStatus,
    "not-published"
  );
}

const conflict = result.manualReview.find(
  (job) => job.id === "test-conflict"
);

assert.equal(conflict.countryCode, null);
assert.equal(
  conflict.classification,
  "source-country-conflict-review"
);

assert.equal(result.summary.databaseWrites, 0);
assert.equal(result.summary.jobsPublished, 0);

console.log("PASS: Input records validated");
console.log("PASS: Explicit countries classified");
console.log("PASS: Remote country classification");
console.log("PASS: Multi-country held for review");
console.log("PASS: Worldwide remote held for review");
console.log("PASS: Country conflicts held for review");
console.log("PASS: Ambiguous locations held for review");
console.log("PASS: All candidates remain unpublished");

console.log("\nPHASE 2 ADAPTER TEST PASSED");
console.table(result.summary);
