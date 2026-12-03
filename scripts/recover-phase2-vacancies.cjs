"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");

const {
  classifyDiscoveryCandidate
} = require("../lib/jobs/phase2-discovery-classifier.cjs");

const {
  validateEmployerUrl
} = require("../lib/jobs/phase2-employer-url-policy.cjs");

const day3 = process.argv[2];
const day4 = process.argv[3];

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

function identity(provider, token) {
  return (
    provider.toLowerCase() +
    ":" +
    token.toLowerCase()
  );
}

const protectedFiles = [
  "config/job-sources.json",
  "config/job-sources-expansion.json",
  "config/job-sources-phase2-candidates.json",
  "scripts/reverify-phase2-vacancies.cjs",
  "lib/jobs/phase2-discovery-classifier.cjs",
  "lib/jobs/international-location.ts",
  "lib/jobs/phase2-employer-url-policy.cjs",
  path.join(day3, "Day4_Manual_Review.json"),
  path.join(day4, "Day4_Reverified_Candidates.json"),
  path.join(day4, "Day4_Changed_Candidates.json"),
  path.join(day4, "Day4_Deferred_Candidates.json"),
  path.join(day4, "Day4_Not_Observed.json"),
  path.join(day4, "Day4_Current_Feed_Snapshots.json")
];

const originalHashes = protectedFiles.map(hash);

const active = [
  ...read(protectedFiles[0]).sources,
  ...read(protectedFiles[1]).sources
];

const prospects = read(protectedFiles[2]).sources;

const manual = read(protectedFiles[7]);
const confirmed = read(protectedFiles[8]);
const changed = read(protectedFiles[9]);
const deferred = read(protectedFiles[10]);
const notObserved = read(protectedFiles[11]);
const snapshots = read(protectedFiles[12]);

assert.equal(active.length, 139);
assert.equal(prospects.length, 67);
assert.equal(manual.length, 2157);
assert.equal(confirmed.length, 586);
assert.equal(changed.length, 58);
assert.equal(deferred.length, 95);
assert.equal(notObserved.length, 22);
assert.equal(snapshots.length, 14);

assert.ok(
  prospects.every(source => source.enabled === false)
);

const sourceMap = new Map();

for (const source of [...active, ...prospects]) {

  const key = identity(source.provider, source.token);

  assert.ok(!sourceMap.has(key));

  sourceMap.set(key, source);
}

const COUNTRIES = {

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

// Explicit, conservative location aliases.
// No country inferred from employer headquarters.

const CITY_ALIASES = new Map([
  ["mumbai", "IN"],
  ["navi mumbai", "IN"],
  ["pune", "IN"],
  ["bengaluru", "IN"],
  ["bangalore", "IN"],
  ["hyderabad, telangana", "IN"],
  ["new delhi", "IN"],
  ["gurugram", "IN"],
  ["gurgaon", "IN"],
  ["noida", "IN"],
  ["chennai", "IN"],
  ["kolkata", "IN"],

  ["dubai", "AE"],
  ["abu dhabi", "AE"],
  ["sharjah", "AE"],

  ["london, england", "GB"],
  ["edinburgh, scotland", "GB"],
  ["belfast, northern ireland", "GB"],

  ["berlin", "DE"],
  ["munich", "DE"],
  ["frankfurt am main", "DE"],

  ["toronto, ontario", "CA"],
  ["vancouver, british columbia", "CA"],
  ["montreal, quebec", "CA"],
  ["ottawa, ontario", "CA"],

  ["sydney, nsw", "AU"],
  ["melbourne, victoria", "AU"],
  ["brisbane, queensland", "AU"],

  ["san francisco, california", "US"],
  ["san francisco, ca", "US"],
  ["san francisco, ca, usa", "US"],
  ["new york city, new york", "US"],
  ["new york, ny", "US"],
  ["new york, ny, usa", "US"],
  ["seattle, washington", "US"],
  ["seattle, wa", "US"],
  ["chicago, illinois", "US"],
  ["chicago, il", "US"],
  ["austin, texas", "US"],
  ["austin, tx", "US"],
  ["san jose, california", "US"],
  ["los angeles, california", "US"],
  ["boston, massachusetts", "US"],
  ["boston, ma", "US"],
  ["washington, dc", "US"],
  ["washington, d.c.", "US"],

  ["dublin, ireland", "IE"],
  ["amsterdam", "NL"],
  ["rotterdam", "NL"],
  ["lyon", "FR"],
  ["paris, ile-de-france", "FR"],
  ["paris, ile de france", "FR"],

  ["tokyo", "JP"],
  ["osaka", "JP"],
  ["tokyo, japan", "JP"],

  ["riyadh", "SA"],
  ["jeddah", "SA"],
  ["doha", "QA"],

  ["kuala lumpur", "MY"],
  ["petaling jaya", "MY"],
  ["johor bahru", "MY"],

  ["auckland, new zealand", "NZ"],
  ["wellington, new zealand", "NZ"],
  ["christchurch, new zealand", "NZ"]
]);

function normalize(value) {

  return str(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function sourceDetails(row) {

  const parts = String(row.sourceId ?? "").split(":");

  if (parts.length !== 3) {
    return null;
  }

  const [provider, token, jobId] = parts;

  if (
    !["greenhouse", "lever", "ashby"].includes(provider) ||
    !/^[a-zA-Z0-9_-]+$/.test(token) ||
    !jobId ||
    String(row.sourceJobId) !== jobId
  ) {
    return null;
  }

  const key = identity(provider, token);
  const source = sourceMap.get(key);

  if (
    !source ||
    normalize(source.company) !== normalize(row.company)
  ) {
    return null;
  }

  return {
    key,
    provider,
    token: source.token,
    company: source.company,
    jobId
  };
}

// Reuse the existing validated GET-only feed functions.
// Avoid maintaining another copy of the provider engine.

const engine = fs.readFileSync(
  protectedFiles[3],
  "utf8"
);

const start = engine.indexOf(
  "async function fetchJson(url)"
);

const end = engine.indexOf(
  "const verified = [];"
);

assert.ok(start >= 0 && end > start);

const extracted = engine.slice(start, end);

assert.ok(
  extracted.includes("async function getFeed(source)")
);

assert.ok(
  extracted.includes("function validUrl(source, job)")
);

assert.ok(
  !/\b(?:insertOne|insertMany|updateOne|updateMany|deleteOne|deleteMany|bulkWrite|replaceOne)\s*\(/.test(
    extracted
  )
);

const delay = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

const feedEngine = new Function(
  "assert",
  "str",
  "delay",
  "validateEmployerUrl",
  `
  "use strict";

  let networkRequests = 0;

  ${extracted}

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

const feeds = new Map();

function registerSnapshot(snapshot) {

  assert.equal(snapshot.complete, true);
  assert.ok(Array.isArray(snapshot.jobs));

  const key = identity(
    snapshot.provider,
    snapshot.token
  );

  assert.equal(snapshot.sourceKey, key);
  assert.ok(sourceMap.has(key));

  const jobs = new Map();

  for (const job of snapshot.jobs) {

    if (!job.id) {
      continue;
    }

    assert.ok(
      !jobs.has(String(job.id)),
      "Duplicate feed identity"
    );

    jobs.set(String(job.id), job);
  }

  feeds.set(key, {
    ...snapshot,
    jobMap: jobs
  });
}

for (const snapshot of snapshots) {
  registerSnapshot(snapshot);
}

const input = [
  ...manual.map(row => ({
    row,
    origin: "original-manual-review"
  })),

  ...changed.map(row => ({
    row,
    origin: "changed-candidate"
  })),

  ...deferred.map(row => ({
    row,
    origin: "deferred-candidate"
  }))
];

assert.equal(input.length, 2310);

const missingFeeds = new Map();

for (const item of input) {

  const source = sourceDetails(item.row);

  if (source && !feeds.has(source.key)) {
    missingFeeds.set(source.key, source);
  }
}

const fetchFailures = [];

async function loadMissingFeeds() {

  const pending = [...missingFeeds.values()];

  console.log(
    "Existing cached employer feeds:",
    feeds.size
  );

  console.log(
    "Additional feeds required:",
    pending.length
  );

  async function worker() {

    while (pending.length) {

      const source = pending.shift();

      try {

        const jobs =
          await feedEngine.getFeed(source);

        registerSnapshot({

          sourceKey: source.key,

          company: source.company,

          provider: source.provider,

          token: source.token,

          complete: true,

          fetchedAt:
            new Date().toISOString(),

          jobs
        });

        console.log(
          "ADDITIONAL FEED:",
          source.company,
          "| Entries:", jobs.length
        );

      } catch (error) {

        fetchFailures.push({

          sourceKey: source.key,

          company: source.company,

          error: error.message
        });
      }

      await delay(750);
    }
  }

  await Promise.all(
    Array.from(
      { length: 3 },
      () => worker()
    )
  );
}

// Resolve only explicit or narrowly mapped locations.
// Broad remote and mixed-country listings remain deferred.

function resolveLocation(job) {

  const raw = str(job.location);

  if (!raw) {
    return null;
  }

  if (
    /\b(?:worldwide|global|anywhere|emea|apac|latam|across|outside|excluding|except|or|and|other than)\b|[\/&]/i.test(raw)
  ) {
    return null;
  }

  const direct = classifyDiscoveryCandidate({

    location: raw,

    countryCode:
      str(job.country).toUpperCase() || null
  });

  if (
    direct.eligibleForFurtherVerification &&
    COUNTRIES[direct.candidate.countryCode]
  ) {

    return {

      countryCode:
        direct.candidate.countryCode,

      locationLabel:
        direct.candidate.locationLabel,

      method:
        "explicit-country-classification"
    };
  }

  // Remote vacancies require explicit country
  // evidence from the original classifier.

  if (
    /\b(?:remote|wfh|work from home|hybrid)\b/i.test(raw)
  ) {
    return null;
  }

  const segments = raw.split(/[;|]/)
    .map(value => value.trim())
    .filter(Boolean);

  if (!segments.length) {
    return null;
  }

  const resolved = [];

  for (const segment of segments) {

    const directSegment =
      classifyDiscoveryCandidate({
        location: segment
      });

    let code = null;

    if (
      directSegment.eligibleForFurtherVerification &&
      COUNTRIES[directSegment.candidate.countryCode]
    ) {

      code =
        directSegment.candidate.countryCode;

    } else {

      code =
        CITY_ALIASES.get(normalize(segment)) || null;
    }

    if (!code) {
      return null;
    }

    resolved.push(code);
  }

  const unique = new Set(resolved);

  if (unique.size !== 1) {
    return null;
  }

  const code = resolved[0];

  const providerCountry =
    str(job.country).toUpperCase();

  if (providerCountry && providerCountry !== code) {
    return null;
  }

  return {

    countryCode: code,

    locationLabel:
      raw + " (" + COUNTRIES[code] + ")",

    method:
      "conservative-location-alias"
  };
}

// Minimal regression tests for recovery rules.

assert.equal(
  resolveLocation({
    location: "Riyadh",
    country: "SA"
  })?.countryCode,
  "SA"
);

assert.equal(
  resolveLocation({
    location: "Kuala Lumpur",
    country: "MY"
  })?.countryCode,
  "MY"
);

assert.equal(
  resolveLocation({
    location: "San Francisco, CA"
  })?.countryCode,
  "US"
);

assert.equal(
  resolveLocation({
    location: "London"
  }),
  null
);

assert.equal(
  resolveLocation({
    location: "Paris"
  }),
  null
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

assert.equal(
  resolveLocation({
    location: "Remote - Riyadh"
  }),
  null
);

assert.equal(
  resolveLocation({
    location: "United States excluding California"
  }),
  null
);

console.log(
  "Recovery location regression: PASSED (10/10)"
);

const seenIds = new Set();
const seenSources = new Set();
const seenUrls = new Set();

function urlKey(raw) {

  const url = new URL(raw);

  const jid = url.searchParams.get("gh_jid");

  return (

    url.hostname.toLowerCase() +

    url.pathname
      .replace(/\/$/, "")
      .toLowerCase() +

    (jid ? "?gh_jid=" + jid : "")
  );
}

function registerIdentity(row) {

  const id = String(row.id).toLowerCase();

  const source =
    String(row.sourceId).toLowerCase();

  const url = urlKey(row.officialUrl);

  if (
    seenIds.has(id) ||
    seenSources.has(source) ||
    seenUrls.has(url)
  ) {
    return false;
  }

  seenIds.add(id);
  seenSources.add(source);
  seenUrls.add(url);

  return true;
}

const recovered = [];
const held = [];
const duplicates = [];

const recoveryReasons = Object.create(null);

function hold(item, reason, extra = {}) {

  held.push({

    ...item.row,

    ...extra,

    recoveryOrigin: item.origin,

    recoveryStatus: "held-for-review",

    recoveryReason: reason,

    publicationStatus: "not-published",

    productionApproved: false,

    employerOwnershipVerified: false
  });

  recoveryReasons[reason] =
    (recoveryReasons[reason] || 0) + 1;
}

function processRecoveryItem(item) {

  const row = item.row;

  assert.equal(
    row.publicationStatus,
    "not-published"
  );

  const source = sourceDetails(row);

  if (!source) {

    hold(item, "source-identity-review");
    return;
  }

  const feed = feeds.get(source.key);

  if (!feed) {

    hold(item, "current-feed-unavailable");
    return;
  }

  const job = feed.jobMap.get(source.jobId);

  if (!job) {

    hold(item, "not-observed-in-current-feed");
    return;
  }

  if (
    !job.title ||
    !feedEngine.validUrl(source, job)
  ) {

    hold(item, "current-url-or-title-review");
    return;
  }

  if (
    /\b(?:talent pool|talent community|expression of interest|general application|future opportunities|open application|spontaneous application|register your interest)\b/i.test(job.title)
  ) {

    hold(item, "non-specific-opening");
    return;
  }

  const location = resolveLocation(job);

  if (!location) {

    hold(item, "location-not-safely-resolved", {
      currentLocation: job.location
    });

    return;
  }

  // Changed title or URL must not be silently accepted.

  const previousTitle =
    row.previousValues?.title ?? row.title;

  const previousUrl =
    row.previousValues?.officialUrl ?? row.officialUrl;

  if (
    str(previousTitle) !== str(job.title) ||
    previousUrl !== job.url
  ) {

    hold(item, "material-title-or-url-change", {

      currentTitle: job.title,

      currentOfficialUrl: job.url
    });

    return;
  }

  const record = {

    ...row,

    title: job.title,

    location: job.location,

    locationLabel:
      location.locationLabel,

    countryCode:
      location.countryCode,

    country:
      COUNTRIES[location.countryCode],

    officialUrl: job.url,

    locationReviewStatus:
      "verified",

    recoveryOrigin:
      item.origin,

    recoveryMethod:
      location.method,

    recoveryStatus:
      "recovered-for-approval",

    revalidationStatus:
      "current-feed-confirmed",

    verificationStatus:
      "current-feed-reverified",

    lastVerifiedAt:
      feed.fetchedAt,

    publicationStatus:
      "not-published",

    reviewStatus:
      "pending-manual-review",

    employerOwnershipVerified:
      false,

    productionApproved:
      false,

    day5ApprovalRequired:
      true
  };

  if (!registerIdentity(record)) {

    duplicates.push({

      ...record,

      recoveryReason:
        "duplicate-candidate-identity"
    });

    return;
  }

  recovered.push(record);
}

async function main() {

  await loadMissingFeeds();

  for (const row of confirmed) {

    assert.equal(
      row.publicationStatus,
      "not-published"
    );

    assert.equal(
      row.productionApproved,
      false
    );

    assert.ok(
      registerIdentity(row),
      "Duplicate confirmed candidate"
    );
  }

  console.log(
    "Records submitted for recovery:",
    input.length
  );

  for (const item of input) {
    processRecoveryItem(item);
  }

  assert.equal(

    recovered.length +
    held.length +
    duplicates.length,

    input.length
  );

  const combined = [
    ...confirmed,
    ...recovered
  ];

  assert.ok(

    combined.every(row =>

      row.publicationStatus === "not-published" &&

      row.productionApproved === false &&

      row.employerOwnershipVerified === false &&

      row.locationReviewStatus === "verified" &&

      Boolean(COUNTRIES[row.countryCode])
    )
  );

  const countryCounts = Object.fromEntries(
    Object.keys(COUNTRIES).map(code => [code, 0])
  );

  for (const row of combined) {
    countryCounts[row.countryCode]++;
  }

  assert.equal(

    Object.values(countryCounts)
      .reduce((sum, count) => sum + count, 0),

    combined.length
  );

  protectedFiles.forEach((file, index) => {

    assert.equal(

      hash(file),

      originalHashes[index],

      "Protected file unexpectedly changed"
    );
  });

  const recoveryMethods = Object.create(null);

  for (const row of recovered) {

    const method = row.recoveryMethod;

    recoveryMethods[method] =
      (recoveryMethods[method] || 0) + 1;
  }

  const baseline = 3942;
  const target = 5000;

  const summary = {

    day: 4,

    milestone: 2,

    mode: "READ_ONLY_CANDIDATE_RECOVERY",

    previouslyConfirmed:
      confirmed.length,

    recoveryInput:
      input.length,

    originalManualReview:
      manual.length,

    changedInput:
      changed.length,

    deferredInput:
      deferred.length,

    recoveredCandidates:
      recovered.length,

    remainingReview:
      held.length,

    recoveryDuplicates:
      duplicates.length,

    previouslyNotObserved:
      notObserved.length,

    totalCandidatesForFinalValidation:
      combined.length,

    cachedFeedsReused:
      snapshots.length,

    additionalFeedsRequested:
      missingFeeds.size,

    additionalFeedFailures:
      fetchFailures.length,

    totalAvailableFeeds:
      feeds.size,

    networkRequests:
      feedEngine.getRequests(),

    recoveryMethods,

    remainingReviewReasons:
      recoveryReasons,

    countryCounts,

    existingPublicEligibleBaseline:
      baseline,

    potentialTotalIfAllApproved:
      baseline + combined.length,

    remainingToTargetIfAllApproved:
      Math.max(
        0,
        target - baseline - combined.length
      ),

    productionSourcesEnabled: 0,

    databaseConnections: 0,

    databaseWrites: 0,

    jobsStaged: 0,

    jobsPublished: 0
  };

  const output = path.join(

    "global-job-audit",

    "phase2-day4-recovery-" +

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
    "Day4_Recovered_Candidates.json",
    recovered
  );

  save(
    "Day4_Combined_Candidates.json",
    combined
  );

  save(
    "Day4_Remaining_Review.json",
    held
  );

  save(
    "Day4_Recovery_Duplicates.json",
    duplicates
  );

  save(
    "Day4_Additional_Feed_Failures.json",
    fetchFailures
  );

  save(
    "Day4_Excluded_Not_Observed.json",
    notObserved
  );

  save(
    "Day4_Complete_Feed_Snapshots.json",

    [...feeds.values()].map(
      ({ jobMap, ...snapshot }) => snapshot
    )
  );

  save(
    "Day4_Milestone_2_Summary.json",
    summary
  );

  console.log(
    "\n===== RECOVERY METHODS ====="
  );

  console.table(recoveryMethods);

  console.log(
    "\n===== REMAINING REVIEW REASONS ====="
  );

  console.table(recoveryReasons);

  console.log(
    "\n===== FINAL CANDIDATE COUNTRY COVERAGE ====="
  );

  console.table(countryCounts);

  console.log(
    "\n===== DAY 4 MILESTONE 2 SUMMARY ====="
  );

  console.log(
    JSON.stringify(summary, null, 2)
  );

  console.log("\nReports:", output);

  console.log(
    "Protected files unchanged."
  );

  console.log(
    "All candidates remain unpublished."
  );

  console.log(
    "Database writes: ZERO"
  );

  console.log(
    "\nDAY 4 MILESTONE 2 VALIDATION PASSED"
  );
}

main().catch(error => {

  console.error(error);

  process.exitCode = 1;
});