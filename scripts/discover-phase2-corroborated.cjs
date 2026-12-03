"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");

const { MongoClient } = require("mongodb");

require("@next/env").loadEnvConfig(process.cwd());

const {
  classifyDiscoveryCandidate
} = require("../lib/jobs/phase2-discovery-classifier.cjs");

const registryPath = process.argv[2];

const protectedFiles = [
  "config/job-sources.json",
  "config/job-sources-expansion.json",
  "config/job-sources-phase2-candidates.json",
  "scripts/discover-global-phase2.mjs",
  registryPath
];

const COUNTRY_CODES = [
  "IN", "AE", "SG", "GB",
  "DE", "CA", "AU", "US",
  "IE", "NL", "FR", "JP",
  "SA", "QA", "MY", "NZ"
];

const allowedCountries =
  new Set(COUNTRY_CODES);

const CONCURRENCY = 3;

function read(file) {
  return JSON.parse(
    fs.readFileSync(file, "utf8")
      .replace(/^\uFEFF/, "")
  );
}

function hash(file) {
  return crypto.createHash("sha256")
    .update(fs.readFileSync(file))
    .digest("hex");
}

function str(value) {
  return typeof value === "string"
    ? value.trim()
    : "";
}

function identity(source) {
  return (
    source.provider.toLowerCase() +
    ":" +
    source.token.toLowerCase()
  );
}

const originalHashes =
  protectedFiles.map(hash);

const registry = read(registryPath);

assert.equal(
  registry.mode,
  "DISCOVERY_ONLY"
);

assert.equal(
  registry.productionActivation,
  false
);

const sources = registry.sources;

assert.equal(sources.length, 10);

const active = [
  ...read(protectedFiles[0]).sources,
  ...read(protectedFiles[1]).sources
];

assert.equal(active.length, 139);

const activeKeys =
  new Set(active.map(identity));

assert.equal(
  new Set(sources.map(identity)).size,
  sources.length
);

for (const source of sources) {

  assert.equal(source.enabled, false);

  assert.equal(
    source.productionApproved,
    false
  );

  assert.equal(
    source.discoveryEligible,
    true
  );

  assert.equal(
    source.ownershipEvidenceCorroborated,
    true
  );

  assert.ok(
    Array.isArray(source.ownershipEvidence) &&
    source.ownershipEvidence.length > 0
  );

  assert.ok(
    !activeKeys.has(identity(source))
  );

  assert.ok(
    ["greenhouse", "lever", "ashby"]
      .includes(source.provider)
  );

  assert.ok(
    /^[a-zA-Z0-9_-]+$/.test(source.token)
  );
}

const delay = ms =>
  new Promise(resolve =>
    setTimeout(resolve, ms)
  );

let networkRequests = 0;

async function fetchJson(url) {

  for (let attempt = 1; attempt <= 3; attempt++) {

    networkRequests++;

    try {

      const response = await fetch(url, {

        method: "GET",

        headers: {
          Accept: "application/json",
          "User-Agent":
            "PDS-JobConnect-Discovery/2.0"
        },

        redirect: "error",

        signal:
          AbortSignal.timeout(20000)
      });

      if (!response.ok) {

        const status = response.status;

        if (response.body) {
          await response.body.cancel();
        }

        if (
          attempt < 3 &&
          (status === 429 || status >= 500)
        ) {
          await delay(attempt * 2000);
          continue;
        }

        throw new Error("HTTP " + status);
      }

      return await response.json();

    } catch (error) {

      if (attempt === 3) {
        throw error;
      }

      if (/^HTTP 4/.test(error.message) &&
          !/^HTTP 429/.test(error.message)) {
        throw error;
      }

      await delay(attempt * 2000);
    }
  }
}

function joinLocations(values) {

  return [

    ...new Set(

      values.map(value => {

        if (typeof value === "string") {
          return value.trim();
        }

        return str(value?.location) ||
          str(value?.name);

      }).filter(Boolean)
    )

  ].join("; ");
}

// Retrieve vacancies from supported ATS feeds.

async function getFeed(source) {

  const token =
    encodeURIComponent(source.token);

  if (source.provider === "greenhouse") {

    const data = await fetchJson(
      "https://boards-api.greenhouse.io/v1/boards/" +
      token + "/jobs"
    );

    assert.ok(Array.isArray(data.jobs));

    return data.jobs.map(job => ({

      id: String(job.id ?? ""),

      title: str(job.title),

      location:
        str(job.location?.name),

      country: "",

      url:
        str(job.absolute_url)
    }));
  }

  if (source.provider === "ashby") {

    const data = await fetchJson(
      "https://api.ashbyhq.com/posting-api/job-board/" +
      token
    );

    assert.ok(Array.isArray(data.jobs));

    return data.jobs
      .filter(job => job.isListed !== false)
      .map(job => ({

        id: String(job.id ?? ""),

        title: str(job.title),

        location: joinLocations([

          job.location,

          ...(Array.isArray(job.secondaryLocations)
            ? job.secondaryLocations
            : [])
        ]),

        country: "",

        url: str(job.jobUrl)
      }));
  }

  if (source.provider === "lever") {

    const jobs = [];
    const ids = new Set();

    let completed = false;

    for (
      let skip = 0;
      skip < 10000;
      skip += 100
    ) {

      const data = await fetchJson(
        "https://api.lever.co/v0/postings/" +
        token +
        "?mode=json&limit=100&skip=" +
        skip
      );

      assert.ok(Array.isArray(data));

      let newIds = 0;

      for (const job of data) {

        const id =
          String(job.id ?? "");

        if (id && !ids.has(id)) {
          ids.add(id);
          newIds++;
        }

        jobs.push({

          id,

          title: str(job.text),

          location: joinLocations([

            job.categories?.location,

            ...(Array.isArray(
              job.categories?.allLocations
            )
              ? job.categories.allLocations
              : [])
          ]),

          country: str(job.country),

          url: str(job.hostedUrl)
        });
      }

      if (data.length < 100) {

        completed = true;
        break;
      }

      if (!newIds) {
        throw new Error(
          "Repeated Lever pagination"
        );
      }

      await delay(750);
    }

    assert.ok(
      completed,
      "Lever pagination safety limit reached"
    );

    return jobs;
  }

  throw new Error("Unsupported ATS provider");
}

// Strict source-specific application URL validation.

function validUrl(source, job) {

  try {

    const url = new URL(job.url);

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.hash
    ) {
      return false;
    }

    const hosts = {

      greenhouse: [
        "boards.greenhouse.io",
        "job-boards.greenhouse.io",
        "job-boards.eu.greenhouse.io"
      ],

      lever: [
        "jobs.lever.co",
        "jobs.eu.lever.co"
      ],

      ashby: [
        "jobs.ashbyhq.com"
      ]
    };

    if (
      !hosts[source.provider]
        .includes(url.hostname)
    ) {
      return false;
    }

    const segments =
      url.pathname
        .split("/")
        .filter(Boolean);

    if (
      String(segments[0] ?? "")
        .toLowerCase() !==
      source.token.toLowerCase()
    ) {
      return false;
    }

    if (source.provider === "greenhouse") {

      return (
        /^[0-9]+$/.test(job.id) &&
        segments.length === 3 &&
        segments[1] === "jobs" &&
        segments[2] === job.id
      );
    }

    return (
      segments.length === 2 &&
      segments[1] === job.id
    );

  } catch {
    return false;
  }
}

function urlKey(raw) {

  try {

    const url = new URL(raw);

    if (url.protocol !== "https:") {
      return "";
    }

    const jobId =
      url.searchParams.get("gh_jid");

    return (
      url.hostname.toLowerCase() +
      url.pathname
        .replace(/\/$/, "")
        .toLowerCase() +
      (jobId ? "?gh_jid=" + jobId : "")
    );

  } catch {
    return "";
  }
}

const existingIds = new Set();
const existingSourceIds = new Set();
const existingUrls = new Set();

const seenIds = new Set();
const seenSourceIds = new Set();
const seenUrls = new Set();

const candidates = [];
const manualReview = [];
const rejected = [];
const failures = [];
const sourceResults = [];

const counters = {

  scanned: 0,
  existingDuplicates: 0,
  batchDuplicates: 0,
  invalidRecords: 0
};

let databaseRecordsRead = 0;

// READ-ONLY database duplicate inventory.
// No insert, update, delete or bulk-write operations.

async function loadDatabaseInventory() {

  const uri =
    process.env.MONGODB_URI ||
    process.env.MONGO_URI;

  const dbName =
    process.env.MONGODB_DB_NAME ||
    process.env.MONGODB_DB ||
    "prime-digital-school";

  assert.ok(uri, "MongoDB URI missing");

  assert.equal(
    dbName,
    "prime-digital-school"
  );

  const client = new MongoClient(uri, {

    serverSelectionTimeoutMS: 15000,

    appName:
      "PDS-Phase2-ReadOnly-Discovery"
  });

  try {

    await client.connect();

    const db = client.db(dbName);

    const collections = [
      "job_listings",
      "job_listing_import_staging"
    ];

    for (const name of collections) {

      const cursor = db.collection(name)
        .find({}, {

          projection: {

            _id: 0,

            id: 1,

            sourceId: 1,

            officialUrl: 1,

            applicationUrl: 1,

            url: 1
          }
        });

      let count = 0;

      for await (const row of cursor) {

        count++;

        databaseRecordsRead++;

        if (row.id) {

          existingIds.add(
            String(row.id).toLowerCase()
          );
        }

        if (row.sourceId) {

          existingSourceIds.add(
            String(row.sourceId)
              .toLowerCase()
          );
        }

        for (const raw of [

          row.officialUrl,

          row.applicationUrl,

          row.url

        ]) {

          const key = urlKey(raw);

          if (key) {
            existingUrls.add(key);
          }
        }
      }

      console.log(
        "Read-only collection:",
        name,
        "| Records:", count
      );
    }

  } finally {

    await client.close();
  }
}

function processJob(source, job) {

  counters.scanned++;

  if (
    !job.id ||
    !job.title ||
    !validUrl(source, job)
  ) {

    counters.invalidRecords++;

    rejected.push({

      company: source.company,

      provider: source.provider,

      token: source.token,

      ...job,

      reason:
        "invalid-job-or-application-url",

      publicationStatus:
        "not-published"
    });

    return "rejected";
  }

  const sourceId =
    source.provider + ":" +
    source.token + ":" +
    job.id;

  const sourceKey =
    sourceId.toLowerCase();

  const id = "global-" +

    crypto.createHash("sha256")
      .update(sourceId)
      .digest("hex")
      .slice(0, 20);

  const normalizedUrl =
    urlKey(job.url);

  if (

    existingIds.has(id.toLowerCase()) ||

    existingSourceIds.has(sourceKey) ||

    existingUrls.has(normalizedUrl)

  ) {

    counters.existingDuplicates++;

    return "existing-duplicate";
  }

  if (

    seenIds.has(id) ||

    seenSourceIds.has(sourceKey) ||

    seenUrls.has(normalizedUrl)

  ) {

    counters.batchDuplicates++;

    return "batch-duplicate";
  }

  seenIds.add(id);
  seenSourceIds.add(sourceKey);
  seenUrls.add(normalizedUrl);

  const base = {

    id,

    company: source.company,

    title: job.title,

    location: job.location,

    countryCode:
      job.country || null,

    officialUrl: job.url,

    source: source.provider,

    sourceId,

    sourceJobId: job.id,

    publicationStatus:
      "not-published",

    reviewStatus:
      "pending-manual-review",

    verificationStatus:
      "official-feed-discovered",

    ownershipEvidenceCorroborated:
      true,

    employerOwnershipVerified:
      false,

    productionApproved:
      false,

    discoveryBatch:
      "GLOBAL_PHASE2_CORROBORATED",

    discoveredAt:
      new Date().toISOString()
  };

  const result =
    classifyDiscoveryCandidate(base);

  const record = {

    ...result.candidate,

    publicationStatus:
      "not-published",

    reviewStatus:
      "pending-manual-review",

    employerOwnershipVerified:
      false,

    productionApproved:
      false
  };

  // Expressions of interest and talent pools
  // are not treated as confirmed open vacancies.

  const nonSpecificOpening =

    /\b(?:talent pool|talent community|expression of interest|general application|future opportunities|open application)\b/i
      .test(job.title);

  const complexLocation =

    /\b(?:and|or|except|excluding|outside|across)\b|[\/&]/i
      .test(job.location);

  if (

    !result.eligibleForFurtherVerification ||

    !allowedCountries.has(record.countryCode) ||

    complexLocation ||

    nonSpecificOpening

  ) {

    manualReview.push({

      ...record,

      countryCode: null,

      country: null,

      locationReviewStatus:
        "needs-review",

      reason:

        nonSpecificOpening

          ? "non-specific-opening-review"

          : complexLocation

            ? "complex-location-review"

            : record.classification ||
              "location-review-required"
    });

    return "manual-review";
  }

  candidates.push(record);

  return "candidate";
}

async function main() {

  console.log(
    "Corroborated sources:", sources.length
  );

  console.log(
    "Mode: READ-ONLY DISCOVERY"
  );

  console.log(
    "Production activation: DISABLED"
  );

  console.log(
    "\n===== DATABASE DUPLICATE INVENTORY ====="
  );

  await loadDatabaseInventory();

  console.log(
    "\n===== BULK EMPLOYER DISCOVERY ====="
  );

  const pending = [...sources];

  async function worker() {

    while (pending.length) {

      const source = pending.shift();

      try {

        const jobs =
          await getFeed(source);

        const stats = {

          company: source.company,

          provider: source.provider,

          scanned: jobs.length,

          candidates: 0,

          manualReview: 0,

          existingDuplicates: 0,

          batchDuplicates: 0,

          rejected: 0
        };

        for (const job of jobs) {

          const outcome =
            processJob(source, job);

          switch (outcome) {

            case "candidate":
              stats.candidates++;
              break;

            case "manual-review":
              stats.manualReview++;
              break;

            case "existing-duplicate":
              stats.existingDuplicates++;
              break;

            case "batch-duplicate":
              stats.batchDuplicates++;
              break;

            case "rejected":
              stats.rejected++;
              break;
          }
        }

        sourceResults.push(stats);

        console.log(
          source.company,
          "| Scanned:", stats.scanned,
          "| Candidates:", stats.candidates,
          "| Review:", stats.manualReview
        );

      } catch (error) {

        failures.push({

          company: source.company,

          provider: source.provider,

          token: source.token,

          error: error.message
        });

        console.log(
          "SOURCE DEFERRED:",
          source.company,
          error.message
        );
      }

      await delay(750);
    }
  }

  await Promise.all(
    Array.from(
      { length: CONCURRENCY },
      () => worker()
    )
  );

  const countryCounts =
    Object.fromEntries(
      COUNTRY_CODES.map(
        code => [code, 0]
      )
    );

  for (const record of candidates) {

    assert.ok(
      allowedCountries.has(
        record.countryCode
      )
    );

    assert.equal(
      record.locationReviewStatus,
      "verified"
    );

    countryCounts[record.countryCode]++;
  }

  // Final safety assertions.

  assert.equal(

    sourceResults.length +
    failures.length,

    sources.length
  );

  assert.equal(

    candidates.length +

    manualReview.length +

    rejected.length +

    counters.existingDuplicates +

    counters.batchDuplicates,

    counters.scanned
  );

  const records = [
    ...candidates,
    ...manualReview
  ];

  assert.ok(

    records.every(record =>

      record.publicationStatus ===
        "not-published" &&

      record.productionApproved === false &&

      record.employerOwnershipVerified === false
    )
  );

  assert.equal(

    new Set(
      records.map(
        row => row.sourceId.toLowerCase()
      )
    ).size,

    records.length
  );

  assert.ok(

    manualReview.every(record =>

      record.countryCode === null &&

      record.locationReviewStatus ===
        "needs-review"
    )
  );

  protectedFiles.forEach(
    (file, index) => {

      assert.equal(
        hash(file),
        originalHashes[index],
        "Protected file unexpectedly changed"
      );
    }
  );

  candidates.sort(
    (a, b) =>
      a.countryCode.localeCompare(b.countryCode) ||
      a.company.localeCompare(b.company) ||
      a.title.localeCompare(b.title)
  );

  const newCountries = [
    "US", "IE", "NL", "FR",
    "JP", "SA", "QA", "MY", "NZ"
  ];

  const summary = {

    mode:
      "READ_ONLY_PHASE2_DISCOVERY",

    registeredDiscoverySources:
      sources.length,

    successfulSources:
      sourceResults.length,

    failedSources:
      failures.length,

    networkRequests,

    databaseRecordsRead,

    scannedVacancies:
      counters.scanned,

    existingDuplicates:
      counters.existingDuplicates,

    withinBatchDuplicates:
      counters.batchDuplicates,

    invalidRecords:
      rejected.length,

    candidatesForFurtherVerification:
      candidates.length,

    manualReview:
      manualReview.length,

    countriesWithCandidates:

      COUNTRY_CODES.filter(
        code => countryCounts[code] > 0
      ).length,

    newCountryCandidates:

      newCountries.reduce(
        (sum, code) =>
          sum + countryCounts[code],
        0
      ),

    countryCounts,

    productionSourcesEnabled: 0,

    databaseWrites: 0,

    jobsStaged: 0,

    jobsPublished: 0
  };

  const output = path.join(

    "global-job-audit",

    "phase2-milestone9-discovery-" +

    new Date().toISOString()
      .replace(/[:.]/g, "-")
  );

  fs.mkdirSync(output, {
    recursive: true
  });

  function save(name, data) {

    fs.writeFileSync(

      path.join(output, name),

      JSON.stringify(data, null, 2) + "\n",

      {
        encoding: "utf8",
        flag: "wx"
      }
    );
  }

  save(
    "Phase2_Candidates.json",
    candidates
  );

  save(
    "Phase2_Manual_Review.json",
    manualReview
  );

  save(
    "Phase2_Rejected.json",
    rejected
  );

  save(
    "Phase2_Source_Failures.json",
    failures
  );

  save(
    "Phase2_Source_Results.json",
    sourceResults
  );

  save(
    "Phase2_Country_Coverage.json",
    countryCounts
  );

  save(
    "Milestone_9_Summary.json",
    summary
  );

  console.log(
    "\n===== EMPLOYER DISCOVERY RESULTS ====="
  );

  console.table(sourceResults);

  console.log(
    "\n===== COUNTRY COVERAGE ====="
  );

  console.table(countryCounts);

  console.log(
    "\n===== SOURCE FAILURES ====="
  );

  console.table(failures);

  console.log(
    "\n===== REPRESENTATIVE DISCOVERY CANDIDATES ====="
  );

  console.log(
    JSON.stringify(
      candidates.slice(0, 5),
      null,
      2
    )
  );

  console.log(
    "\n===== MILESTONE 9 SUMMARY ====="
  );

  console.log(
    JSON.stringify(summary, null, 2)
  );

  console.log("\nReports:", output);

  console.log(
    "All protected files unchanged."
  );

  console.log(
    "All discovered records remain unpublished."
  );

  console.log(
    "Database writes: ZERO"
  );

  if (
    !sourceResults.length ||
    !candidates.length
  ) {

    console.log(
      "Discovery results require review."
    );

    process.exitCode = 2;

  } else {

    console.log(
      "\nMILESTONE 9 DISCOVERY VALIDATION PASSED"
    );
  }
}

main().catch(error => {

  console.error(error);

  process.exitCode = 1;
});