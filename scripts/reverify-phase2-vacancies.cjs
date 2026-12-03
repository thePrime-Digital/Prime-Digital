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

const folder = process.argv[2];

const protectedFiles = [
  "config/job-sources.json",
  "config/job-sources-expansion.json",
  "config/job-sources-phase2-candidates.json",
  "scripts/discover-global-phase2.mjs",
  "scripts/discover-phase2-corroborated.cjs",
  path.join(folder, "Day4_Verification_Candidates.json"),
  path.join(folder, "Day4_Manual_Review.json")
];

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

const originalHashes =
  protectedFiles.map(hash);

const candidates = read(
  protectedFiles[5]
);

const manualInput = read(
  protectedFiles[6]
);

assert.equal(candidates.length, 761);
assert.equal(manualInput.length, 2157);

const active = [
  ...read(protectedFiles[0]).sources,
  ...read(protectedFiles[1]).sources
];

const prospects =
  read(protectedFiles[2]).sources;

assert.equal(active.length, 139);
assert.equal(prospects.length, 67);

assert.ok(
  prospects.every(
    source => source.enabled === false
  )
);

const sourceMap = new Map();

for (const source of [
  ...active,
  ...prospects
]) {

  const key = identity(
    source.provider,
    source.token
  );

  assert.ok(
    !sourceMap.has(key),
    "Duplicate registered source identity"
  );

  sourceMap.set(key, source);
}

const codes = new Set([
  "IN", "AE", "SG", "GB",
  "DE", "CA", "AU", "US",
  "IE", "NL", "FR", "JP",
  "SA", "QA", "MY", "NZ"
]);

const delay = ms =>
  new Promise(resolve =>
    setTimeout(resolve, ms)
  );

let networkRequests = 0;

function sourceDetails(row) {

  const parts =
    String(row.sourceId ?? "").split(":");

  if (parts.length !== 3) {
    return null;
  }

  const [provider, token, jobId] = parts;

  if (
    !["greenhouse", "lever", "ashby"]
      .includes(provider) ||
    !/^[a-zA-Z0-9_-]+$/.test(token) ||
    !jobId ||
    String(row.sourceJobId) !== jobId
  ) {
    return null;
  }

  const key = identity(provider, token);

  const registered = sourceMap.get(key);

  if (!registered) {
    return null;
  }

  if (
    String(row.company).trim().toLowerCase() !==
    String(registered.company).trim().toLowerCase()
  ) {
    return null;
  }

  return {
    key,
    provider,
    token: registered.token,
    jobId,
    company: registered.company
  };
}

async function fetchJson(url) {

  for (let attempt = 1; attempt <= 3; attempt++) {

    networkRequests++;

    try {

      const response = await fetch(url, {

        method: "GET",

        headers: {
          Accept: "application/json",
          "User-Agent":
            "PDS-JobConnect-Reverification/2.0"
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

        throw new Error("HTTP " + status);
      }

      return await response.json();

    } catch (error) {

      if (
        attempt === 3 ||
        (
          /^HTTP 4/.test(error.message) &&
          !/^HTTP 429/.test(error.message)
        )
      ) {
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

      location: str(job.location?.name),

      country: "",

      url: str(job.absolute_url)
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
    const seen = new Set();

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

        const id = String(job.id ?? "");

        if (id && seen.has(id)) {
          throw new Error(
            "Duplicate or unstable Lever pagination"
          );
        }

        if (id) {
          seen.add(id);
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

      assert.ok(
        newIds > 0,
        "Repeated Lever page"
      );

      await delay(750);
    }

    assert.ok(
      completed,
      "Pagination safety limit reached"
    );

    return jobs;
  }

  throw new Error("Unsupported provider");
}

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

    const segments =
      url.pathname.split("/")
        .filter(Boolean);

    if (

      hosts[source.provider]
        ?.includes(url.hostname) &&

      String(segments[0] ?? "")
        .toLowerCase() ===
        source.token.toLowerCase()

    ) {

      if (source.provider === "greenhouse") {

        return (
          /^[0-9]+$/.test(job.id) &&
          segments.length === 3 &&
          segments[1] === "jobs" &&
          segments[2] === job.id &&
          !url.search
        );
      }

      return (
        segments.length === 2 &&
        segments[1] === job.id &&
        !url.search
      );
    }

    // Existing restricted custom-domain policy.

    return validateEmployerUrl(

      {
        provider: source.provider,
        token: source.token
      },

      {
        sourceJobId: job.id,
        officialUrl: job.url
      }

    ).patternMatched === true;

  } catch {
    return false;
  }
}

const verified = [];
const deferred = [];
const notObserved = [];
const changed = [];
const failures = [];
const feedSnapshots = [];
const groups = new Map();

function safeRecord(row, extra = {}) {

  return {

    ...row,

    ...extra,

    publicationStatus:
      "not-published",

    reviewStatus:
      "pending-manual-review",

    employerOwnershipVerified:
      false,

    productionApproved:
      false
  };
}

function defer(row, reason, extra = {}) {

  deferred.push(

    safeRecord(row, {

      ...extra,

      countryCode: null,

      country: null,

      locationReviewStatus:
        "needs-review",

      revalidationStatus:
        "deferred",

      reason
    })
  );
}

for (const row of candidates) {

  assert.equal(
    row.publicationStatus,
    "not-published"
  );

  const source = sourceDetails(row);

  if (!source) {

    defer(
      row,
      "source-identity-review"
    );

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

function processRow(row, source, job) {

  if (!job) {

    notObserved.push(

      safeRecord(row, {

        revalidationStatus:
          "not-observed-in-current-feed",

        reason:
          "job-id-not-found-in-complete-feed"
      })
    );

    return;
  }

  if (!job.title || !validUrl(source, job)) {

    defer(
      row,
      "current-job-url-or-title-review"
    );

    return;
  }

  const base = safeRecord(row, {

    title: job.title,

    location: job.location,

    locationLabel: job.location,

    countryCode:
      job.country || null,

    officialUrl: job.url
  });

  const result =
    classifyDiscoveryCandidate(base);

  const nonSpecificOpening =

    /\b(?:talent pool|talent community|expression of interest|general application|future opportunities|open application)\b/i
      .test(job.title);

  if (

    !result.eligibleForFurtherVerification ||

    !codes.has(result.candidate.countryCode) ||

    nonSpecificOpening

  ) {

    defer(

      row,

      nonSpecificOpening

        ? "non-specific-opening-review"

        : "current-location-review",

      {
        currentTitle: job.title,
        currentLocation: job.location,
        currentOfficialUrl: job.url
      }
    );

    return;
  }

  const differences = [];

  if (str(row.title) !== job.title) {
    differences.push("title");
  }

  if (
    str(row.location) !== job.location
  ) {
    differences.push("location");
  }

  if (
    row.countryCode !==
      result.candidate.countryCode
  ) {
    differences.push("country");
  }

  if (
    row.officialUrl !== job.url
  ) {
    differences.push("officialUrl");
  }

  if (differences.length) {

    changed.push(

      safeRecord(

        result.candidate,

        {

          revalidationStatus:
            "changed-requires-review",

          changedFields:
            differences,

          previousValues: {

            title: row.title,

            location: row.location,

            countryCode: row.countryCode,

            officialUrl: row.officialUrl
          }
        }
      )
    );

    return;
  }

  verified.push(

    safeRecord(

      result.candidate,

      {

        revalidationStatus:
          "current-feed-confirmed",

        verificationStatus:
          "current-feed-reverified",

        lastVerifiedAt:
          new Date().toISOString(),

        day5ApprovalRequired:
          true
      }
    )
  );
}

async function main() {

  const pending = [
    ...groups.values()
  ];

  console.log(
    "Candidates to reverify:",
    candidates.length
  );

  console.log(
    "Employer feed groups:",
    pending.length
  );

  console.log(
    "Manual review records reserved:",
    manualInput.length
  );

  console.log(
    "Database connection: NONE"
  );

  console.log(
    "Production activation: DISABLED"
  );

  async function worker() {

    while (pending.length) {

      const group = pending.shift();

      const { source, rows } = group;

      let jobs;
      let feedMap;

      try {

        jobs = await getFeed(source);

        feedMap = new Map();

        for (const job of jobs) {

          if (!job.id) {
            continue;
          }

          assert.ok(
            !feedMap.has(job.id),
            "Duplicate feed vacancy identity"
          );

          feedMap.set(job.id, job);
        }

      } catch (error) {

        failures.push({

          company: source.company,

          provider: source.provider,

          token: source.token,

          affectedCandidates:
            rows.length,

          error: error.message
        });

        for (const row of rows) {

          defer(
            row,
            "feed-reverification-unavailable"
          );
        }

        console.log(
          "DEFERRED:",
          source.company,
          error.message
        );

        await delay(750);

        continue;
      }

      // Save current feed snapshots so that
      // Milestone 2 can reuse the same data.

      feedSnapshots.push({

        sourceKey: source.key,

        company: source.company,

        provider: source.provider,

        token: source.token,

        complete: true,

        fetchedAt:
          new Date().toISOString(),

        jobs
      });

      for (const row of rows) {

        const details = sourceDetails(row);

        processRow(

          row,

          source,

          feedMap.get(details.jobId)
        );
      }

      console.log(

        "CHECKED:",

        source.company,

        "| Current feed:", jobs.length,

        "| Candidates checked:", rows.length
      );

      await delay(750);
    }
  }

  await Promise.all(

    Array.from(
      { length: 3 },
      () => worker()
    )
  );

  // Final accounting and safety validation.

  const all = [

    ...verified,

    ...changed,

    ...deferred,

    ...notObserved
  ];

  assert.equal(
    all.length,
    candidates.length
  );

  assert.equal(

    new Set(
      all.map(row =>
        String(row.sourceId).toLowerCase()
      )
    ).size,

    all.length
  );

  assert.ok(

    all.every(row =>

      row.publicationStatus ===
        "not-published" &&

      row.productionApproved === false &&

      row.employerOwnershipVerified === false
    )
  );

  assert.ok(

    verified.every(row =>

      row.locationReviewStatus ===
        "verified" &&

      codes.has(row.countryCode)
    )
  );

  protectedFiles.forEach((file, index) => {

    assert.equal(
      hash(file),
      originalHashes[index],
      "Protected file unexpectedly changed"
    );
  });

  const countryCounts =
    Object.fromEntries(

      [...codes].map(
        code => [code, 0]
      )
    );

  for (const row of verified) {
    countryCounts[row.countryCode]++;
  }

  const summary = {

    day: 4,

    milestone: 1,

    mode: "READ_ONLY_REVERIFICATION",

    inputCandidates:
      candidates.length,

    employerFeedGroups:
      groups.size,

    successfulFeedGroups:
      feedSnapshots.length,

    failedFeedGroups:
      failures.length,

    networkRequests,

    currentFeedConfirmed:
      verified.length,

    changedRequiresReview:
      changed.length,

    deferred:
      deferred.length,

    notObservedInCurrentFeed:
      notObserved.length,

    originalManualReviewReserved:
      manualInput.length,

    cachedFeedEntries:

      feedSnapshots.reduce(

        (sum, feed) =>
          sum + feed.jobs.length,

        0
      ),

    countryCounts,

    productionSourcesEnabled: 0,

    databaseConnections: 0,

    databaseWrites: 0,

    jobsStaged: 0,

    jobsPublished: 0
  };

  const output = path.join(

    "global-job-audit",

    "phase2-day4-reverification-" +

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
    "Day4_Reverified_Candidates.json",
    verified
  );

  save(
    "Day4_Changed_Candidates.json",
    changed
  );

  save(
    "Day4_Deferred_Candidates.json",
    deferred
  );

  save(
    "Day4_Not_Observed.json",
    notObserved
  );

  save(
    "Day4_Feed_Failures.json",
    failures
  );

  save(
    "Day4_Current_Feed_Snapshots.json",
    feedSnapshots
  );

  save(
    "Day4_Milestone_1_Summary.json",
    summary
  );

  console.log(
    "\n===== REVERIFIED COUNTRY COVERAGE ====="
  );

  console.table(countryCounts);

  console.log(
    "\n===== DAY 4 MILESTONE 1 SUMMARY ====="
  );

  console.log(
    JSON.stringify(summary, null, 2)
  );

  console.log("\nReports:", output);

  console.log(
    "Protected files unchanged."
  );

  console.log(
    "Current feed snapshots saved for reuse."
  );

  console.log(
    "Database writes: ZERO"
  );

  console.log(
    "Jobs published: ZERO"
  );

  if (!verified.length) {

    console.log(
      "No unchanged candidates confirmed."
    );

    process.exitCode = 2;

  } else {

    console.log(
      "\nDAY 4 MILESTONE 1 VALIDATION PASSED"
    );
  }
}

main().catch(error => {

  console.error(error);

  process.exitCode = 1;
});