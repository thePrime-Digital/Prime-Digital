"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");

const folder = process.argv[2];

const protectedFiles = [
  "config/job-sources.json",
  "config/job-sources-expansion.json",
  "config/job-sources-phase2-candidates.json",
  "scripts/discover-global-phase2.mjs"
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

function identity(source) {
  return (
    source.provider.toLowerCase() +
    ":" +
    source.token.toLowerCase()
  );
}

const originalHashes =
  protectedFiles.map(hash);

const active = [
  ...read(protectedFiles[0]).sources,
  ...read(protectedFiles[1]).sources
];

const prospects =
  read(protectedFiles[2]).sources;

const originalResults = read(
  path.join(
    folder,
    "Employer_All_Results.json"
  )
);

assert.equal(active.length, 139);
assert.equal(prospects.length, 67);
assert.equal(originalResults.length, 67);

assert.ok(
  prospects.every(
    source => source.enabled === false
  )
);

const activeKeys = new Set(
  active.map(identity)
);

assert.equal(
  new Set(
    prospects.map(identity)
  ).size,
  67
);

assert.ok(
  prospects.every(
    source =>
      !activeKeys.has(identity(source))
  )
);

const originalMap = new Map(
  originalResults.map(
    source => [source.company, source]
  )
);

assert.equal(originalMap.size, 67);

// Official career websites identified.
// These are research starting points.
// They are not automatic ownership approvals.

const officialCareerPages = {

  "ShopBack":
    "https://corporate.shopback.com/careers",

  "Halter":
    "https://www.halterhq.com/careers",

  "Anthropic":
    "https://www.anthropic.com/careers/jobs",

  "Airwallex":
    "https://careers.airwallex.com/jobs/"
};

const review = [];

for (const source of prospects) {

  const initial =
    originalMap.get(source.company);

  assert.ok(
    initial,
    "Missing original employer verification"
  );

  let category;
  let observedJobs = 0;
  let matchingUrls = 0;
  let evidenceStatus;

  if (source.previousSource) {

    assert.ok(source.recoveryEvidence);

    assert.equal(
      source.verificationStatus,
      "alternative-feed-observed"
    );

    category =
      "standard-ats-ownership-review";

    observedJobs =
      source.recoveryEvidence.observedJobs || 0;

    matchingUrls =
      source.recoveryEvidence.matchingBoardUrls || 0;

    evidenceStatus =
      "recovered-feed-observed";

  } else {

    assert.equal(
      identity(source),
      identity(initial)
    );

    observedJobs =
      initial.jobsObserved || 0;

    matchingUrls =
      initial.usableBoardUrls || 0;

    evidenceStatus =
      initial.status;

    switch (initial.status) {

      case "accessible-with-jobs":

        category =
          "standard-ats-ownership-review";

        break;

      case "feed-url-review-required":

        category =
          "branded-or-regional-url-review";

        break;

      case "accessible-empty":

        category =
          "empty-feed-deferred";

        break;

      default:

        category =
          "unresolved-source-deferred";
    }
  }

  const employerCareerWebsite =

    officialCareerPages[source.company] ||

    source.employerCareerWebsite ||

    null;

  review.push({

    company: source.company,

    provider: source.provider,

    token: source.token,

    sourceIdentity:
      identity(source),

    careerBoard:
      source.careerBoard,

    employerCareerWebsite,

    targetCountries:
      source.targetCountries,

    category,

    evidenceStatus,

    observedJobs,

    matchingBoardUrls:
      matchingUrls,

    previousSource:
      source.previousSource ?? null,

    providerResearch:
      source.providerResearch ?? null,

    ownershipEvidence: {

      officialCareerPage:
        employerCareerWebsite,

      directBoardLinkVerified:
        false,

      employerIdentityConfirmed:
        false,

      reviewedAt:
        null,

      reviewNotes:
        null
    },

    ownershipVerified:
      false,

    enabled:
      false,

    approvalStatus:
      "pending-manual-approval"
  });
}

// Prioritise higher-volume sources
// and underserved international markets.

const priorityCountries = new Set([
  "SA", "QA", "MY", "NZ"
]);

function priorityScore(source) {

  const priorityMarkets =
    source.targetCountries.filter(
      country =>
        priorityCountries.has(country)
    ).length;

  return (
    priorityMarkets * 1000 +
    source.observedJobs
  );
}

review.sort(
  (a, b) =>
    priorityScore(b) -
    priorityScore(a)
);

const standard = review.filter(
  source =>
    source.category ===
      "standard-ats-ownership-review"
);

const branded = review.filter(
  source =>
    source.category ===
      "branded-or-regional-url-review"
);

const empty = review.filter(
  source =>
    source.category ===
      "empty-feed-deferred"
);

const unresolved = review.filter(
  source =>
    source.category ===
      "unresolved-source-deferred"
);

const ownershipQueue = [
  ...standard,
  ...branded
].sort(
  (a, b) =>
    priorityScore(b) -
    priorityScore(a)
);

const sumJobs = sources =>
  sources.reduce(
    (sum, source) =>
      sum + source.observedJobs,
    0
  );

// Validate against completed recovery audits.

assert.equal(review.length, 67);
assert.equal(standard.length, 30);
assert.equal(branded.length, 6);
assert.equal(empty.length, 2);
assert.equal(unresolved.length, 29);
assert.equal(ownershipQueue.length, 36);

assert.equal(sumJobs(standard), 4691);
assert.equal(sumJobs(branded), 2818);
assert.equal(sumJobs(review), 7509);

assert.ok(
  review.every(
    source =>
      source.enabled === false &&
      source.ownershipVerified === false
  )
);

const coverage = Object.create(null);

for (const source of ownershipQueue) {

  for (const country of source.targetCountries) {

    coverage[country] =
      (coverage[country] || 0) + 1;
  }
}

protectedFiles.forEach(
  (file, index) => {

    assert.equal(
      hash(file),
      originalHashes[index],
      "Protected file unexpectedly changed"
    );
  }
);

const summary = {

  activeSources:
    active.length,

  prospectiveSources:
    prospects.length,

  combinedInventory:
    active.length + prospects.length,

  standardATSReview:
    standard.length,

  brandedURLReview:
    branded.length,

  accessibleEmpty:
    empty.length,

  unresolvedSources:
    unresolved.length,

  ownershipReviewQueue:
    ownershipQueue.length,

  observedVacancyEntries:
    sumJobs(review),

  standardATSObservedEntries:
    sumJobs(standard),

  brandedURLObservedEntries:
    sumJobs(branded),

  recoveredConfigurations:
    review.filter(
      source => source.previousSource
    ).length,

  ownershipApprovals: 0,

  newlyEnabledSources: 0,

  networkRequests: 0,

  databaseConnections: 0,

  databaseWrites: 0,

  jobsPublished: 0
};

const output = path.join(

  "global-job-audit",

  "phase2-ownership-review-" +

  new Date().toISOString()
    .replace(/[:.]/g, "-")
);

fs.mkdirSync(output, {
  recursive: true
});

function save(name, data) {

  fs.writeFileSync(

    path.join(output, name),

    JSON.stringify(
      data,
      null,
      2
    ) + "\n",

    {
      encoding: "utf8",
      flag: "wx"
    }
  );
}

save(
  "Employer_Master_Review.json",
  review
);

save(
  "Employer_Ownership_Queue.json",
  ownershipQueue
);

save(
  "Employer_Standard_ATS_Review.json",
  standard
);

save(
  "Employer_Branded_URL_Review.json",
  branded
);

save(
  "Employer_Empty_Deferred.json",
  empty
);

save(
  "Employer_Unresolved_Deferred.json",
  unresolved
);

save(
  "Employer_Ownership_Summary.json",
  summary
);

console.log(
  "\n===== PRIORITISED EMPLOYER OWNERSHIP QUEUE ====="
);

console.table(
  ownershipQueue.map(source => ({

    company: source.company,

    provider: source.provider,

    token: source.token,

    jobs: source.observedJobs,

    targetMarkets:
      source.targetCountries.join(", "),

    category: source.category,

    ownershipVerified:
      source.ownershipVerified
  }))
);

console.log(
  "\n===== TARGET MARKET SOURCE COVERAGE ====="
);

console.table(coverage);

console.log(
  "\n===== DEFERRED EMPLOYERS ====="
);

console.table(
  [...empty, ...unresolved].map(
    source => ({

      company: source.company,

      provider: source.provider,

      category: source.category,

      enabled: source.enabled
    })
  )
);

console.log(
  "\n===== OWNERSHIP REVIEW SUMMARY ====="
);

console.table(summary);

console.log("\nReports:", output);

console.log(
  "All 67 prospective sources remain disabled."
);

console.log(
  "Ownership approval remains pending."
);

console.log(
  "All protected files unchanged."
);

console.log(
  "\nEMPLOYER OWNERSHIP INVENTORY VALIDATION PASSED"
);