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

const {
  validateEmployerUrl
} = require("../lib/jobs/phase2-employer-url-policy.cjs");

const EXPECTED = 600;
const BATCH = "GLOBAL_PHASE2_DAY5_20261127";

const EXPECTED_HASH =
  "06c7ed4a4b95a6d3c1a78e92d5be365e24ad7923222c9ee2ac5c83d4821b7536";

const packageFile = process.argv[2];
const ownershipFile = process.argv[3];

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

const clean = value =>
  String(value ?? "").trim().toLowerCase();

const delay = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

const protectedFiles = [
  packageFile,
  ownershipFile,
  "config/job-sources.json",
  "config/job-sources-expansion.json",
  "config/job-sources-phase2-candidates.json",
  "scripts/reverify-phase2-vacancies.cjs",
  "scripts/recover-phase2-vacancies.cjs"
];

const hashes = protectedFiles.map(hash);

assert.equal(hash(packageFile), EXPECTED_HASH);

const candidates = read(packageFile);

assert.equal(candidates.length, EXPECTED);

const prospects = read(protectedFiles[4]).sources;

assert.equal(prospects.length, 67);
assert.ok(prospects.every(s => s.enabled === false));

const registry = new Map(prospects.map(s => [
  clean(`${s.provider}:${s.token}`), s
]));

const ownershipRegistry = read(ownershipFile);

assert.equal(ownershipRegistry.mode, "DISCOVERY_ONLY");
assert.equal(ownershipRegistry.productionActivation, false);

const ownershipSources = new Map(
  ownershipRegistry.sources.map(s => [
    clean(`${s.provider}:${s.token}`), s
  ])
);

const countries = {
  IN: "India",
  AE: "United Arab Emirates",
  SG: "Singapore",
  GB: "United Kingdom",
  DE: "Germany",
  CA: "Canada",
  AU: "Australia",
  US: "United States",
  IE: "Ireland",
  NL: "Netherlands",
  FR: "France",
  JP: "Japan",
  SA: "Saudi Arabia",
  QA: "Qatar",
  MY: "Malaysia",
  NZ: "New Zealand"
};

// Reuse existing feed retrieval and URL validation.

const engine = fs.readFileSync(
  protectedFiles[5], "utf8"
);

const engineStart = engine.indexOf(
  "async function fetchJson(url)"
);

const engineEnd = engine.indexOf(
  "const verified = [];"
);

assert.ok(engineStart >= 0 && engineEnd > engineStart);

const engineCode = engine.slice(
  engineStart, engineEnd
);

assert.ok(
  !/\b(?:insertOne|insertMany|updateOne|updateMany|deleteOne|deleteMany|bulkWrite|replaceOne)\s*\(/.test(
    engineCode
  )
);

const feedEngine = new Function(
  "assert",
  "str",
  "delay",
  "validateEmployerUrl",
  `
  "use strict";
  let networkRequests = 0;

  ${engineCode}

  return {
    getFeed,
    validUrl,
    getRequests: () => networkRequests
  };
  `
)(
  assert,
  str,
  delay,
  validateEmployerUrl
);

// Reuse the existing conservative location recovery rules.

const recoveryCode = fs.readFileSync(
  protectedFiles[6], "utf8"
);

function extract(startMarker, endMarker) {

  const start = recoveryCode.indexOf(startMarker);

  const end = recoveryCode.indexOf(
    endMarker, start + startMarker.length
  );

  assert.ok(start >= 0 && end > start);

  return recoveryCode.slice(start, end);
}

const aliasCode = extract(
  "const CITY_ALIASES = new Map(",
  "function normalize(value)"
);

const normalizationCode = extract(
  "function normalize(value)",
  "function sourceDetails(row)"
);

const resolutionCode = extract(
  "function resolveLocation(job)",
  "// Minimal regression tests"
);

const resolveLocation = new Function(
  "str",
  "classifyDiscoveryCandidate",
  "COUNTRIES",
  `
  "use strict";

  ${aliasCode}

  ${normalizationCode}

  ${resolutionCode}

  return resolveLocation;
  `
)(
  str,
  classifyDiscoveryCandidate,
  countries
);

// Verify the reused location engine.

assert.equal(
  resolveLocation({
    location: "Riyadh",
    country: "SA"
  })?.countryCode,
  "SA"
);

assert.equal(
  resolveLocation({
    location: "San Francisco, CA"
  })?.countryCode,
  "US"
);

assert.equal(
  resolveLocation({
    location: "Remote - Global"
  }),
  null
);

assert.equal(
  resolveLocation({
    location: "Riyadh; Kuala Lumpur"
  }),
  null
);

assert.equal(
  resolveLocation({
    location: "Riyadh",
    country: "AE"
  }),
  null
);

console.log("Location engine regression: PASSED");

function normalizedUrl(raw) {

  try {

    const url = new URL(raw);

    if (url.protocol !== "https:") return "";

    const hostname =
      url.hostname === "boards.greenhouse.io"
        ? "job-boards.greenhouse.io"
        : url.hostname;

    const jid = url.searchParams.get("gh_jid");

    return (
      hostname.toLowerCase() +
      url.pathname.replace(/\/+$/, "").toLowerCase() +
      (jid ? "?gh_jid=" + jid : "")
    );

  } catch {
    return "";
  }
}

const candidateMap = new Map();

const sourceIds = new Set();
const urlKeys = new Set();

for (const row of candidates) {

  assert.ok(row.id && row.sourceId && row.officialUrl);

  const id = clean(row.id);
  const sourceId = clean(row.sourceId);
  const url = normalizedUrl(row.officialUrl);

  assert.ok(url);

  assert.ok(!candidateMap.has(id));
  assert.ok(!sourceIds.has(sourceId));
  assert.ok(!urlKeys.has(url));

  candidateMap.set(id, row);
  sourceIds.add(sourceId);
  urlKeys.add(url);
}

const uri =
  process.env.MONGODB_URI ||
  process.env.MONGO_URI;

const dbName =
  process.env.MONGODB_DB_NAME ||
  process.env.MONGODB_DB ||
  "prime-digital-school";

assert.ok(uri);
assert.equal(dbName, "prime-digital-school");

const client = new MongoClient(uri, {
  serverSelectionTimeoutMS: 15000,
  appName: "PDS-Phase2-PublicationDryRun"
});

const publicFilter = {
  publicationStatus: { $ne: "not-published" },
  locationReviewStatus: { $ne: "needs-review" },
  status: { $nin: ["closed", "expired"] }
};

function matchesCandidate(row) {

  return (

    candidateMap.has(clean(row.id)) ||

    sourceIds.has(clean(row.sourceId)) ||

    [
      row.officialUrl,
      row.applicationUrl,
      row.url
    ].some(value =>
      urlKeys.has(normalizedUrl(value))
    )
  );
}

async function inspectDatabase() {

  await client.connect();

  try {

    const db = client.db(dbName);

    const live = db.collection("job_listings");

    const staging = db.collection(
      "job_listing_import_staging"
    );

    const liveTotal =
      await live.countDocuments({});

    const stagingTotal =
      await staging.countDocuments({});

    const publicTotal =
      await live.countDocuments(publicFilter);

    const staged = await staging.find({
      batchId: BATCH
    }).toArray();

    assert.equal(staged.length, EXPECTED);

    const seen = new Set();

    for (const row of staged) {

      const id = clean(row.id);
      const original = candidateMap.get(id);

      assert.ok(original);
      assert.ok(!seen.has(id));

      seen.add(id);

      // The immutable package fields must match.

      for (const field of Object.keys(original)) {

        if ([
          "stagingStatus",
          "stagingApproved"
        ].includes(field)) {
          continue;
        }

        assert.deepEqual(
          row[field],
          original[field],
          `Staging field mismatch: ${field} / ${row.id}`
        );
      }

      assert.equal(row.batchId, BATCH);
      assert.equal(row.stagingStatus, "staged");
      assert.equal(row.stagingApproved, true);
      assert.equal(row.productionApproved, false);
      assert.equal(row.employerOwnershipVerified, false);
      assert.equal(row.locationApprovalRequired, true);
      assert.equal(row.publicationStatus, "not-published");
      assert.equal(row.reviewStatus, "pending-manual-review");

      assert.ok(!("publishedAt" in row));

      assert.equal(
        row.stagingAuthorisation?.approvedPackageHash,
        EXPECTED_HASH
      );

      assert.equal(
        row.stagingAuthorisation?.publicationAuthorised,
        false
      );
    }

    assert.equal(seen.size, EXPECTED);

    let liveCollisions = 0;
    let otherStagingCollisions = 0;
    let recordsRead = staged.length;

    for await (const row of live.find({}, {
      projection: {
        id: 1,
        sourceId: 1,
        officialUrl: 1,
        applicationUrl: 1,
        url: 1
      }
    })) {

      recordsRead++;

      if (matchesCandidate(row)) {
        liveCollisions++;
      }
    }

    for await (const row of staging.find({
      batchId: { $ne: BATCH }
    }, {
      projection: {
        id: 1,
        sourceId: 1,
        officialUrl: 1,
        applicationUrl: 1,
        url: 1
      }
    })) {

      recordsRead++;

      if (matchesCandidate(row)) {
        otherStagingCollisions++;
      }
    }

    assert.equal(liveCollisions, 0);
    assert.equal(otherStagingCollisions, 0);

    return {
      liveTotal,
      stagingTotal,
      publicTotal,
      stagedCount: staged.length,
      recordsRead,
      liveCollisions,
      otherStagingCollisions
    };

  } finally {
    await client.close();
  }
}

const groups = new Map();

const eligible = [];
const held = [];
const feedFailures = [];
const employerReview = [];

function hold(row, reason) {

  held.push({
    ...row,
    publicationReviewStatus: "held-for-review",
    publicationReviewReason: reason,
    publicationStatus: "not-published",
    productionApproved: false,
    employerOwnershipVerified: false,
    locationApprovalRequired: true
  });
}

function sourceEvidence(row) {

  const parts = row.sourceId.split(":");

  if (parts.length !== 3) return null;

  const [provider, token, jobId] = parts;

  const key = clean(`${provider}:${token}`);

  const source = registry.get(key);
  const evidence = ownershipSources.get(key);

  if (

    !source ||
    !evidence ||

    source.enabled !== false ||
    evidence.enabled !== false ||

    evidence.discoveryEligible !== true ||

    evidence.ownershipEvidenceCorroborated !== true ||

    evidence.productionApproved !== false ||

    clean(source.company) !== clean(row.company) ||

    clean(evidence.company) !== clean(row.company) ||

    String(row.sourceJobId) !== jobId ||

    !Array.isArray(evidence.ownershipEvidence) ||

    evidence.ownershipEvidence.length === 0

  ) {
    return null;
  }

  if (
    new URL(row.careerUrl).href !==
    new URL(source.careerBoard).href
  ) {
    return null;
  }

  return {
    key,
    provider,
    token: source.token,
    company: source.company,
    jobId,
    evidence
  };
}

for (const row of candidates) {

  const source = sourceEvidence(row);

  if (!source) {

    hold(row, "ownership-evidence-mismatch");

    continue;
  }

  if (!groups.has(source.key)) {

    groups.set(source.key, {
      source,
      rows: []
    });
  }

  groups.get(source.key).rows.push(row);
}

async function reviewFeeds() {

  const pending = [...groups.values()];

  async function worker() {

    while (pending.length) {

      const { source, rows } = pending.shift();

      let jobs;
      let currentJobs;

      try {

        jobs = await feedEngine.getFeed(source);

        currentJobs = new Map();

        for (const job of jobs) {

          if (!job.id) continue;

          assert.ok(
            !currentJobs.has(String(job.id)),
            "Duplicate current feed identity"
          );

          currentJobs.set(String(job.id), job);
        }

      } catch (error) {

        feedFailures.push({
          company: source.company,
          affectedCandidates: rows.length,
          error: error.message
        });

        for (const row of rows) {
          hold(row, "current-feed-unavailable");
        }

        continue;
      }

      const fetchedAt = new Date().toISOString();

      let accepted = 0;

      for (const row of rows) {

        const job = currentJobs.get(
          String(row.sourceJobId)
        );

        if (!job) {

          hold(row, "not-observed-in-current-feed");

          continue;
        }

        if (

          str(row.title) !== str(job.title) ||

          str(row.location) !== str(job.location) ||

          row.officialUrl !== job.url ||

          !feedEngine.validUrl(source, job)

        ) {

          hold(row, "current-feed-record-changed");

          continue;
        }

        if (
          /\b(?:talent pool|talent community|expression of interest|general application|future opportunities|open application|spontaneous application|register your interest)\b/i.test(
            job.title
          )
        ) {

          hold(row, "non-specific-opening");

          continue;
        }

        // Check the original classifier first,
        // then the conservative recovery engine.

        const direct = classifyDiscoveryCandidate({
          location: job.location,
          countryCode: str(job.country) || null
        });

        let location = null;

        if (direct.eligibleForFurtherVerification) {

          location = {
            countryCode: direct.candidate.countryCode,
            method: "explicit-country-classification"
          };

        } else {

          location = resolveLocation(job);
        }

        if (

          !location ||

          location.countryCode !== row.countryCode ||

          countries[row.countryCode] !== row.country

        ) {

          hold(row, "location-evidence-mismatch");

          continue;
        }

        eligible.push({

          ...row,

          lastVerifiedAt: fetchedAt,
          lastSeenAt: fetchedAt,

          publicationReviewStatus:
            "eligible-for-final-approval",

          publicationReviewEvidence: {

            reviewedAt: fetchedAt,

            currentFeedConfirmed: true,

            officialUrlMatched: true,

            locationCountryMatched: true,

            locationMethod: location.method,

            ownershipRegistryMatched: true,

            ownershipEvidence:
              source.evidence.ownershipEvidence
          },

          // These remain false until formal approval.
          employerOwnershipVerified: false,
          locationApprovalRequired: true,
          productionApproved: false,

          publicationStatus: "not-published",
          reviewStatus: "pending-manual-review"
        });

        accepted++;
      }

      employerReview.push({

        company: source.company,
        provider: source.provider,
        token: source.token,

        feedEntries: jobs.length,
        candidatesReviewed: rows.length,
        eligibleForApproval: accepted,
        held: rows.length - accepted,

        ownershipEvidenceCorroborated: true,
        formalOwnershipApproval: false
      });

      console.log(
        "REVIEWED:", source.company,
        "| Candidates:", rows.length,
        "| Eligible:", accepted,
        "| Held:", rows.length - accepted
      );

      await delay(750);
    }
  }

  await Promise.all(
    Array.from({ length: 3 }, () => worker())
  );
}

async function main() {

  console.log("\n===== READ-ONLY STAGING VERIFICATION =====");

  const baseline = await inspectDatabase();

  console.table(baseline);

  console.log("\n===== EMPLOYER AND CURRENT FEED REVIEW =====");

  await reviewFeeds();

  assert.equal(
    eligible.length + held.length,
    EXPECTED
  );

  assert.ok(eligible.every(row =>

    row.publicationStatus === "not-published" &&

    row.productionApproved === false &&

    row.employerOwnershipVerified === false &&

    row.locationApprovalRequired === true
  ));

  protectedFiles.forEach((file, index) => {

    assert.equal(hash(file), hashes[index]);
  });

  const countryCounts = Object.fromEntries(
    Object.keys(countries).map(code => [code, 0])
  );

  const heldReasons = Object.create(null);

  for (const row of eligible) {
    countryCounts[row.countryCode]++;
  }

  for (const row of held) {

    const reason = row.publicationReviewReason;

    heldReasons[reason] =
      (heldReasons[reason] || 0) + 1;
  }

  eligible.sort((a, b) => a.id.localeCompare(b.id));

  const output = path.join(
    "global-job-audit",
    "phase2-day5-publication-review-" +
    new Date().toISOString().replace(/[:.]/g, "-")
  );

  fs.mkdirSync(output, { recursive: true });

  function save(name, value) {

    const file = path.join(output, name);

    fs.writeFileSync(
      file,
      JSON.stringify(value, null, 2) + "\n",
      { encoding: "utf8", flag: "wx" }
    );

    return file;
  }

  const approvalFile = save(
    "Day5_Publication_Approval_Package.json",
    eligible
  );

  save("Day5_Publication_Held.json", held);

  save("Day5_Employer_Approval_Review.json", employerReview);

  save("Day5_Publication_Feed_Failures.json", feedFailures);

  const potentialTotal =
    baseline.publicTotal + eligible.length;

  const summary = {

    day: 5,
    milestone: 2,

    mode: "PUBLICATION_DRY_RUN_READ_ONLY",

    batchId: BATCH,

    stagedCandidatesReviewed: EXPECTED,

    stagingIntegrityVerified: EXPECTED,

    databaseRecordsRead: baseline.recordsRead,

    liveDuplicateCollisions: baseline.liveCollisions,

    otherStagingDuplicateCollisions:
      baseline.otherStagingCollisions,

    employersReviewed: groups.size,

    successfulEmployerFeeds: employerReview.length,

    failedEmployerFeeds: feedFailures.length,

    networkRequests: feedEngine.getRequests(),

    eligibleForFinalApproval: eligible.length,

    heldForReview: held.length,

    heldReasons,

    countryCounts,

    currentPublicEligibleJobs: baseline.publicTotal,

    currentProductionRecords: baseline.liveTotal,

    currentStagingRecords: baseline.stagingTotal,

    potentialPublicJobsIfAllApproved: potentialTotal,

    remainingTo5000IfAllApproved:
      Math.max(0, 5000 - potentialTotal),

    formalOwnershipApprovals: 0,

    formalLocationApprovals: 0,

    publicationAuthorised: false,

    databaseWrites: 0,

    jobsPublished: 0,

    productionSourcesEnabled: 0,

    approvalPackage: approvalFile,

    approvalPackageHash: hash(approvalFile),

    protectedFilesUnchanged: true
  };

  save("Day5_Publication_Dry_Run_Summary.json", summary);

  console.log("\n===== EMPLOYER REVIEW =====");

  console.table(employerReview.map(row => ({
    company: row.company,
    reviewed: row.candidatesReviewed,
    eligible: row.eligibleForApproval,
    held: row.held
  })));

  console.log("\n===== COUNTRY COVERAGE =====");

  console.table(countryCounts);

  console.log("\n===== HELD REASONS =====");

  console.table(heldReasons);

  console.log("\n===== PUBLICATION DRY RUN SUMMARY =====");

  console.log(JSON.stringify(summary, null, 2));

  console.log("\nReports:", output);

  console.log("Database writes: ZERO");
  console.log("Jobs published: ZERO");

  assert.ok(
    eligible.length > 0,
    "No eligible candidates available for approval"
  );

  console.log(
    "\nDAY 5 PUBLICATION DRY RUN PASSED"
  );
}

main().catch(error => {

  console.error(error);
  process.exitCode = 1;
});