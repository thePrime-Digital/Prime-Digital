"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { MongoClient, BSON } = require("mongodb");

require("@next/env").loadEnvConfig(process.cwd());

const EXPECTED = 600;
const BATCH = "GLOBAL_PHASE2_DAY5_20261127";

const EXPECTED_HASH =
  "06c7ed4a4b95a6d3c1a78e92d5be365e24ad7923222c9ee2ac5c83d4821b7536";

const packageFile = process.argv[2];
const backupDirectory = process.argv[3];

assert.ok(packageFile);
assert.ok(backupDirectory);

assert.ok(
  process.argv.includes("--stage-only"),
  "Staging-only authorisation required"
);

assert.ok(
  process.argv.includes("--confirm=600"),
  "Exact batch count confirmation required"
);

function hash(file) {
  return crypto.createHash("sha256")
    .update(fs.readFileSync(file))
    .digest("hex");
}

function read(file) {
  return JSON.parse(
    fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")
  );
}

const protectedFiles = [
  "config/job-sources.json",
  "config/job-sources-expansion.json",
  "config/job-sources-phase2-candidates.json",
  packageFile
];

const originalHashes = protectedFiles.map(hash);

assert.equal(hash(packageFile), EXPECTED_HASH);

const candidates = read(packageFile);

assert.ok(Array.isArray(candidates));
assert.equal(candidates.length, EXPECTED);

const registry = read(protectedFiles[2]).sources;

assert.equal(registry.length, 67);
assert.ok(registry.every(row => row.enabled === false));

const sources = new Map(registry.map(row => [
  `${row.provider}:${row.token}`.toLowerCase(),
  row
]));

const countries = new Set([
  "IN", "AE", "SG", "GB",
  "DE", "CA", "AU", "US",
  "IE", "NL", "FR", "JP",
  "SA", "QA", "MY", "NZ"
]);

const clean = value =>
  String(value ?? "").trim().toLowerCase();

function normalizedUrl(value) {
  try {

    const url = new URL(value);

    if (url.protocol !== "https:") return "";

    // Treat equivalent ATS hosts consistently.

    const hostAliases = {
      "boards.greenhouse.io": "job-boards.greenhouse.io"
    };

    const host =
      hostAliases[url.hostname] || url.hostname;

    const jid = url.searchParams.get("gh_jid");

    return (
      host.toLowerCase() +
      url.pathname.replace(/\/+$/, "").toLowerCase() +
      (jid ? "?gh_jid=" + jid : "")
    );

  } catch {
    return "";
  }
}

function assertFresh(row) {

  const verifiedAt = Date.parse(row.lastVerifiedAt);

  assert.ok(
    Number.isFinite(verifiedAt) &&
    verifiedAt <= Date.now() + 60000 &&
    Date.now() - verifiedAt <= 86400000,
    `Feed evidence expired: ${row.id}`
  );
}

const ids = new Set();
const sourceIds = new Set();
const urls = new Set();

const companyCounts = Object.create(null);

const countryCounts = Object.fromEntries(
  [...countries].map(code => [code, 0])
);

for (const row of candidates) {

  for (const field of [
    "id", "title", "company", "companyKey",
    "category", "type", "location",
    "countryCode", "country", "officialUrl",
    "applicationUrl", "careerUrl",
    "sourceId", "sourceJobId"
  ]) {

    assert.ok(
      typeof row[field] === "string" &&
      row[field].trim(),
      `Missing required field: ${field}`
    );
  }

  assert.equal(row.batchId, BATCH);
  assert.equal(row.publicationStatus, "not-published");
  assert.equal(row.productionApproved, false);
  assert.equal(row.stagingApproved, false);
  assert.equal(row.employerOwnershipVerified, false);
  assert.equal(row.ownershipEvidenceCorroborated, true);
  assert.equal(row.locationReviewStatus, "verified");

  assert.equal(
    row.reviewStatus,
    "pending-manual-review"
  );

  assert.ok(!("publishedAt" in row));
  assert.ok(countries.has(row.countryCode));

  assert.equal(
    row.applicationUrl,
    row.officialUrl
  );

  const parts = row.sourceId.split(":");

  assert.equal(parts.length, 3);

  const [provider, token, jobId] = parts;

  const source = sources.get(
    `${provider}:${token}`.toLowerCase()
  );

  assert.ok(source);
  assert.equal(source.enabled, false);
  assert.equal(clean(source.company), clean(row.company));
  assert.equal(row.sourceJobId, jobId);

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

  for (const raw of [
    row.officialUrl,
    row.applicationUrl,
    row.careerUrl
  ]) {

    const url = new URL(raw);

    assert.equal(url.protocol, "https:");

    assert.ok(
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      !url.search
    );

    assert.ok(hosts[provider]?.includes(url.hostname));
  }

  const official = new URL(row.officialUrl);

  const segments = official.pathname
    .split("/")
    .filter(Boolean);

  assert.equal(
    clean(segments[0]),
    clean(source.token)
  );

  if (provider === "greenhouse") {

    assert.ok(
      /^[0-9]+$/.test(jobId) &&
      segments.length === 3 &&
      segments[1] === "jobs" &&
      segments[2] === jobId
    );

  } else {

    assert.ok(
      segments.length === 2 &&
      segments[1] === jobId
    );
  }

  const career = new URL(row.careerUrl);

  assert.equal(
    career.href,
    new URL(source.careerBoard).href
  );

  assertFresh(row);

  const id = clean(row.id);
  const sourceId = clean(row.sourceId);
  const url = normalizedUrl(row.officialUrl);

  assert.ok(url);

  assert.ok(
    !ids.has(id) &&
    !sourceIds.has(sourceId) &&
    !urls.has(url),
    `Duplicate in approved package: ${row.id}`
  );

  ids.add(id);
  sourceIds.add(sourceId);
  urls.add(url);

  countryCounts[row.countryCode]++;

  companyCounts[row.company] =
    (companyCounts[row.company] || 0) + 1;
}

console.log("Candidate validation: PASSED (600/600)");
console.log("Verification freshness: PASSED");
console.log("Employer URL validation: PASSED");
console.log("Within-package duplicate check: PASSED");

const uri =
  process.env.MONGODB_URI ||
  process.env.MONGO_URI;

const databaseName =
  process.env.MONGODB_DB_NAME ||
  process.env.MONGODB_DB ||
  "prime-digital-school";

assert.ok(uri, "MongoDB connection missing");

assert.equal(
  databaseName,
  "prime-digital-school"
);

const client = new MongoClient(uri, {
  serverSelectionTimeoutMS: 15000,
  appName: "PDS-Phase2-Day5-StagingOnly"
});

const publicFilter = {
  publicationStatus: { $ne: "not-published" },
  locationReviewStatus: { $ne: "needs-review" },
  status: { $nin: ["closed", "expired"] }
};

function matchesCandidate(row) {

  if (
    ids.has(clean(row.id)) ||
    sourceIds.has(clean(row.sourceId))
  ) {
    return true;
  }

  return [
    row.officialUrl,
    row.applicationUrl,
    row.url
  ].some(raw => {

    const key = normalizedUrl(raw);

    return key && urls.has(key);
  });
}

async function checkCollisions(collection, session) {

  const options = {
    projection: {
      _id: 0,
      id: 1,
      sourceId: 1,
      officialUrl: 1,
      applicationUrl: 1,
      url: 1
    }
  };

  if (session) options.session = session;

  const cursor = collection.find({}, options);

  let scanned = 0;
  let collisions = 0;

  for await (const row of cursor) {

    scanned++;

    if (matchesCandidate(row)) {
      collisions++;
    }
  }

  return { scanned, collisions };
}

function writeReport(file, data) {
  fs.writeFileSync(
    file,
    JSON.stringify(data, null, 2) + "\n",
    { encoding: "utf8", flag: "wx" }
  );
}

async function main() {

  let committed = false;

  await client.connect();

  try {

    const db = client.db(databaseName);

    const live = db.collection("job_listings");

    const staging = db.collection(
      "job_listing_import_staging"
    );

    console.log("\n===== LIVE DATABASE BASELINE =====");

    const liveBefore = await live.countDocuments({});

    const stagingBefore =
      await staging.countDocuments({});

    const publicBefore =
      await live.countDocuments(publicFilter);

    console.table({
      liveRecords: liveBefore,
      stagingRecords: stagingBefore,
      publicEligibleJobs: publicBefore
    });

    // Abort if this batch has already been staged.

    assert.equal(
      await staging.countDocuments({ batchId: BATCH }),
      0,
      "Batch already exists in staging"
    );

    console.log("\n===== DATABASE DUPLICATE CHECK =====");

    const liveCheck = await checkCollisions(live);

    const stagingCheck =
      await checkCollisions(staging);

    console.table({
      liveRecordsScanned: liveCheck.scanned,
      stagingRecordsScanned: stagingCheck.scanned,
      liveCollisions: liveCheck.collisions,
      stagingCollisions: stagingCheck.collisions
    });

    assert.equal(
      liveCheck.collisions,
      0,
      "Production duplicate detected"
    );

    assert.equal(
      stagingCheck.collisions,
      0,
      "Staging duplicate detected"
    );

    // Backup both affected job inventories.
    // No credentials are written into the backup.

    console.log("\n===== PRE-STAGING DATABASE BACKUP =====");

    fs.mkdirSync(backupDirectory, {
      recursive: true
    });

    const timestamp = new Date()
      .toISOString()
      .replace(/[:.]/g, "-");

    const backupPath = path.join(
      backupDirectory,
      `PDS_Phase2_PreStage_${timestamp}.json`
    );

    const backup = {
      generatedAt: new Date().toISOString(),
      database: databaseName,
      batchId: BATCH,
      collections: {
        job_listings:
          await live.find({}).toArray(),

        job_listing_import_staging:
          await staging.find({}).toArray()
      }
    };

    assert.equal(
      backup.collections.job_listings.length,
      liveBefore,
      "Production changed during backup"
    );

    assert.equal(
      backup.collections.job_listing_import_staging.length,
      stagingBefore,
      "Staging changed during backup"
    );

    fs.writeFileSync(
      backupPath,
      BSON.EJSON.stringify(
        backup,
        null,
        2,
        { relaxed: false }
      ),
      {
        encoding: "utf8",
        flag: "wx"
      }
    );

    const backupHash = hash(backupPath);

    const restored = BSON.EJSON.parse(
      fs.readFileSync(backupPath, "utf8"),
      { relaxed: false }
    );

    assert.equal(
      restored.collections.job_listings.length,
      liveBefore
    );

    assert.equal(
      restored.collections.job_listing_import_staging.length,
      stagingBefore
    );

    console.log("Backup:", backupPath);
    console.log("Backup SHA256:", backupHash);
    console.log("Backup parse validation: PASSED");

    // Confirm protected files have not changed.

    protectedFiles.forEach((file, index) => {

      assert.equal(
        hash(file),
        originalHashes[index],
        "Protected file changed"
      );
    });

    candidates.forEach(assertFresh);

    const now = new Date();

    const documents = candidates.map(row => ({
      ...row,

      batchId: BATCH,
      stagingBatch: BATCH,
      discoveryBatch: BATCH,

      createdAt: now,
      updatedAt: now,
      stagedAt: now,

      stagingStatus: "staged",
      stagingApproved: true,

      stagingAuthorisation: {
        scope: "staging-only",
        approvedCount: EXPECTED,
        approvedPackageHash: EXPECTED_HASH,
        publicationAuthorised: false
      },

      reviewStatus: "pending-manual-review",
      auditStatus: "pending-manual-review",

      employerOwnershipVerified: false,
      locationApprovalRequired: true,
      productionApproved: false,

      publicationStatus: "not-published",

      status: "unverified"
    }));

    assert.equal(documents.length, EXPECTED);

    assert.ok(documents.every(row =>

      row.publicationStatus === "not-published" &&
      row.productionApproved === false &&
      row.employerOwnershipVerified === false &&
      row.locationApprovalRequired === true &&
      row.stagingApproved === true &&
      !("publishedAt" in row)
    ));

    console.log("\n===== AUTHORISED STAGING TRANSACTION =====");

    const session = client.startSession();

    try {

      await session.withTransaction(async () => {

        // Keep transaction operations sequential.

        assert.equal(
          await staging.countDocuments(
            { batchId: BATCH },
            { session }
          ),
          0,
          "Batch already staged"
        );

        const liveCollision =
          await checkCollisions(live, session);

        const stagedCollision =
          await checkCollisions(staging, session);

        assert.equal(
          liveCollision.collisions,
          0,
          "Concurrent production duplicate"
        );

        assert.equal(
          stagedCollision.collisions,
          0,
          "Concurrent staging duplicate"
        );

        candidates.forEach(assertFresh);

        // The only database mutation in this script.
        // No insert/update/delete against job_listings.

        const result = await staging.insertMany(
          documents,
          {
            ordered: true,
            session
          }
        );

        assert.equal(
          result.insertedCount,
          EXPECTED
        );

        const verified = await staging.countDocuments({
          batchId: BATCH,
          publicationStatus: "not-published",
          reviewStatus: "pending-manual-review",
          productionApproved: false,
          employerOwnershipVerified: false,
          stagingApproved: true
        }, { session });

        assert.equal(
          verified,
          EXPECTED,
          "Transactional verification mismatch"
        );

      }, {
        readConcern: { level: "snapshot" },
        writeConcern: { w: "majority" },
        readPreference: "primary"
      });

      committed = true;

    } finally {

      await session.endSession();
    }

    console.log("Staging transaction: COMMITTED");

    console.log("\n===== POST-STAGING VERIFICATION =====");

    const stagedRows = await staging.find({
      batchId: BATCH
    }).toArray();

    assert.equal(stagedRows.length, EXPECTED);

    const stagedIds = new Set(
      stagedRows.map(row => clean(row.id))
    );

    assert.equal(stagedIds.size, EXPECTED);

    assert.ok(
      [...ids].every(id => stagedIds.has(id))
    );

    const incorrectlyStaged =
      stagedRows.filter(row =>

        row.publicationStatus !== "not-published" ||

        row.productionApproved !== false ||

        row.employerOwnershipVerified !== false ||

        row.reviewStatus !== "pending-manual-review" ||

        row.stagingApproved !== true ||

        "publishedAt" in row
      );

    const liveAfter =
      await live.countDocuments({});

    const stagingAfter =
      await staging.countDocuments({});

    const publicAfter =
      await live.countDocuments(publicFilter);

    const liveAfterCheck =
      await checkCollisions(live);

    const registryIntegrity = protectedFiles.every(
      (file, index) =>
        hash(file) === originalHashes[index]
    );

    const output = path.join(
      "global-job-audit",
      "phase2-day5-staging-" + timestamp
    );

    fs.mkdirSync(output, {
      recursive: true
    });

    const validationPassed =
      incorrectlyStaged.length === 0 &&
      liveAfterCheck.collisions === 0 &&
      liveAfter === liveBefore &&
      publicAfter === publicBefore &&
      stagingAfter === stagingBefore + EXPECTED &&
      registryIntegrity;

    const summary = {

      day: 5,
      milestone: 2,

      mode: "AUTHORISED_STAGING_ONLY",

      batchId: BATCH,

      packageHash: EXPECTED_HASH,

      inputCandidates: EXPECTED,

      insertedIntoStaging: EXPECTED,

      verifiedAfterInsert: stagedRows.length,

      stagingValidationFailures:
        incorrectlyStaged.length,

      liveCandidateCollisions:
        liveAfterCheck.collisions,

      liveRecordsBefore: liveBefore,

      liveRecordsAfter: liveAfter,

      stagingRecordsBefore: stagingBefore,

      stagingRecordsAfter: stagingAfter,

      publicEligibleBefore: publicBefore,

      publicEligibleAfter: publicAfter,

      formalOwnershipApprovals: 0,

      productionApprovals: 0,

      stagingApprovals: EXPECTED,

      productionSourcesEnabled: 0,

      productionRecordsModifiedByScript: 0,

      databaseRecordsInserted: EXPECTED,

      jobsPublishedByScript: 0,

      publicationAuthorised: false,

      backupPath,

      backupHash,

      protectedFilesUnchanged:
        registryIntegrity,

      transactionCommitted: committed,

      validationPassed,

      companyCounts,

      countryCounts
    };

    writeReport(
      path.join(output, "Day5_Staging_Apply_Report.json"),
      summary
    );

    console.log("\n===== STAGED EMPLOYER COVERAGE =====");
    console.table(companyCounts);

    console.log("\n===== STAGED COUNTRY COVERAGE =====");
    console.table(countryCounts);

    console.log("\n===== DAY 5 STAGING SUMMARY =====");
    console.log(JSON.stringify(summary, null, 2));

    console.log("\nReports:", output);

    assert.ok(
      validationPassed,
      "Post-staging validation requires review. Do not rerun."
    );

    console.log(
      "\nDAY 5 AUTHORISED STAGING PASSED"
    );

    console.log(
      "All 600 vacancies remain unpublished."
    );

  } catch (error) {

    if (committed) {

      console.error(
        "WARNING: Transaction already committed."
      );

      console.error(
        "Do not rerun or delete records automatically."
      );

    } else {

      console.error(
        "Transaction completion not confirmed."
      );

      console.error(
        "Check batch status before attempting a retry."
      );
    }

    throw error;

  } finally {

    await client.close();
  }
}

main().catch(error => {

  console.error(error);

  process.exitCode = 1;
});