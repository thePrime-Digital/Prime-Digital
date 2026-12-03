"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

const {
  classifyDiscoveryCandidate
} = require("../lib/jobs/phase2-discovery-classifier.cjs");

const sourceCode = fs.readFileSync(
  path.join(__dirname, "discover-global-phase2.mjs"),
  "utf8"
);

function extract(start, end) {
  const first = sourceCode.indexOf(start);

  if (first < 0) {
    throw new Error("Missing start marker: " + start);
  }

  const last = sourceCode.indexOf(
    end,
    first + start.length
  );

  if (last < 0) {
    throw new Error("Missing end marker: " + end);
  }

  return sourceCode.slice(first, last);
}

const mockRequests = [];

let mockResponse;

const context = vm.createContext({
  console,
  URL,
  crypto,
  classifyDiscoveryCandidate,

  fetchJson: async (url) => {
    mockRequests.push(url);
    return mockResponse(url);
  },

  existingIds: new Set(),
  existingSources: new Set(),
  existingUrls: new Set(),

  seenIds: new Set(),
  seenSources: new Set(),
  seenUrls: new Set(),

  candidates: [],
  review: [],

  scannedVacancies: 0,
  existingDuplicates: 0,
});

const helpers = extract(
  "const HOSTS = {",
  "async function fetchJson("
);

const providers = extract(
  "async function getFeed(",
  "const uri ="
);

const processing = extract(
  "function processJob(",
  "const queue ="
);

vm.runInContext(
  helpers + "\n" +
  providers + "\n" +
  processing,
  context,
  { timeout: 5000 }
);

async function run() {
  let passed = 0;

  function pass(message) {
    passed++;
    console.log("PASS:", message);
  }

  // 1. Greenhouse provider response.

  mockResponse = () => ({
    jobs: [{
      id: 101,
      title: "Software Engineer",
      location: {
        name: "New York, United States"
      },
      absolute_url:
        "https://boards.greenhouse.io/test/jobs/101"
    }]
  });

  const greenhouseJobs = await context.getFeed({
    provider: "greenhouse",
    token: "test"
  });

  assert.equal(greenhouseJobs.length, 1);
  assert.equal(greenhouseJobs[0].id, "101");

  assert.equal(
    greenhouseJobs[0].location,
    "New York, United States"
  );

  pass("Greenhouse response mapping");

  // 2. Lever pagination.

  mockResponse = (url) => {
    const skip = new URL(url)
      .searchParams.get("skip");

    if (skip === "0") {
      return Array.from(
        { length: 100 },
        (_, i) => ({
          id: "lever-" + i,
          text: "Data Analyst",
          categories: {
            location: "Toronto, Canada"
          },
          country: "CA",
          hostedUrl:
            "https://jobs.lever.co/test/" + i
        })
      );
    }

    if (skip === "100") {
      return [{
        id: "lever-100",
        text: "Business Analyst",
        categories: {
          location: "Toronto, Canada"
        },
        country: "CA",
        hostedUrl:
          "https://jobs.lever.co/test/100"
      }];
    }

    throw new Error("Unexpected pagination request");
  };

  const leverJobs = await context.getFeed({
    provider: "lever",
    token: "test"
  });

  assert.equal(leverJobs.length, 101);

  assert.equal(
    mockRequests.filter(
      url => url.includes("api.lever.co")
    ).length,
    2
  );

  pass("Lever pagination across multiple pages");

  // 3. Ashby listing and location handling.

  mockResponse = () => ({
    jobs: [
      {
        id: "ashby-1",
        title: "AI Engineer",
        location: "Paris, France",
        secondaryLocations: [
          { location: "London, United Kingdom" }
        ],
        jobUrl:
          "https://jobs.ashbyhq.com/test/ashby-1",
        isListed: true
      },
      {
        id: "ashby-hidden",
        title: "Hidden Job",
        isListed: false
      }
    ]
  });

  const ashbyJobs = await context.getFeed({
    provider: "ashby",
    token: "test"
  });

  assert.equal(ashbyJobs.length, 1);

  assert.equal(
    ashbyJobs[0].location,
    "Paris, France; London, United Kingdom"
  );

  pass("Ashby multi-location mapping and hidden-job exclusion");

  // 4. Process a valid international vacancy.

  const employer = {
    provider: "greenhouse",
    token: "test",
    company: "Integration Test Employer"
  };

  context.processJob(
    employer,
    greenhouseJobs[0]
  );

  assert.equal(context.candidates.length, 1);
  assert.equal(context.candidates[0].countryCode, "US");

  assert.equal(
    context.candidates[0].publicationStatus,
    "not-published"
  );

  pass("International candidate classification");

  // 5. Duplicate source vacancy.

  context.processJob(
    employer,
    greenhouseJobs[0]
  );

  assert.equal(context.candidates.length, 1);
  assert.equal(context.existingDuplicates, 1);

  pass("Within-batch duplicate prevention");

  // 6. Existing database source identity.

  context.existingSources.add(
    "greenhouse:test:existing-1"
  );

  context.processJob(employer, {
    id: "existing-1",
    title: "Existing Vacancy",
    location: "Tokyo, Japan",
    url:
      "https://boards.greenhouse.io/test/jobs/existing-1"
  });

  assert.equal(context.candidates.length, 1);
  assert.equal(context.existingDuplicates, 2);

  pass("Existing source identity duplicate prevention");

  // 7. Existing database URL duplicate.

  context.existingUrls.add(
    "boards.greenhouse.io/test/jobs/existing-url"
  );

  context.processJob(employer, {
    id: "existing-2",
    title: "Existing URL Vacancy",
    location: "Tokyo, Japan",
    url:
      "https://boards.greenhouse.io/test/jobs/existing-url?ref=test"
  });

  assert.equal(context.candidates.length, 1);
  assert.equal(context.existingDuplicates, 3);

  pass("Existing URL duplicate prevention");

  // 8. Reject unofficial application URLs.

  context.processJob(employer, {
    id: "invalid-url",
    title: "Invalid Vacancy",
    location: "Tokyo, Japan",
    url: "https://example.com/fake-job"
  });

  assert.equal(context.candidates.length, 1);
  assert.equal(context.review.length, 0);

  pass("Unofficial application URL rejected");

  // 9. Multi-country vacancy must be held.

  context.processJob({
    provider: "ashby",
    token: "test",
    company: "Integration Test Employer"
  }, ashbyJobs[0]);

  assert.equal(context.review.length, 1);

  assert.equal(
    context.review[0].locationReviewStatus,
    "needs-review"
  );

  assert.equal(
    context.review[0].publicationStatus,
    "not-published"
  );

  pass("Multi-country vacancy held for manual review");

  // 10. Provider-country conflict.

  context.processJob(employer, {
    id: "country-conflict",
    title: "Conflicting Vacancy",
    location: "Tokyo, Japan",
    country: "US",
    url:
      "https://boards.greenhouse.io/test/jobs/conflict"
  });

  assert.equal(context.review.length, 2);

  assert.equal(
    context.review[1].countryCode,
    null
  );

  pass("Provider-country conflict protection");

  // 11. Missing company name.

  context.processJob({
    ...employer,
    company: ""
  }, {
    id: "missing-company",
    title: "Test Vacancy",
    location: "Paris, France",
    url:
      "https://boards.greenhouse.io/test/jobs/missing-company"
  });

  assert.equal(context.review.length, 3);

  pass("Incomplete employer record held for review");

  // 12. Publication protection.

  for (const job of [
    ...context.candidates,
    ...context.review
  ]) {
    assert.equal(
      job.publicationStatus,
      "not-published"
    );
  }

  pass("All processed records remain unpublished");

  console.log("\n===== ENGINE INTEGRATION SUMMARY =====");

  console.table({
    integrationTestsPassed: passed,
    candidates: context.candidates.length,
    manualReview: context.review.length,
    duplicatesPrevented: context.existingDuplicates,
    simulatedRequests: mockRequests.length,
    liveRequests: 0,
    databaseWrites: 0,
    jobsPublished: 0
  });

  console.log(
    "\nALL ENGINE INTEGRATION TESTS PASSED"
  );
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});