"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { MongoClient, BSON } = require("mongodb");

require("@next/env").loadEnvConfig(process.cwd());

const EXPECTED = 595;
const STAGED = 600;
const BATCH = "GLOBAL_PHASE2_DAY5_20261127";

const PACKAGE_HASH =
  "58156761816728bcae79ed04ba62971803af4dd46555464c0636d578f07bd954";

const STAGING_HASH =
  "06c7ed4a4b95a6d3c1a78e92d5be365e24ad7923222c9ee2ac5c83d4821b7536";

const packageFile = process.argv[2];
const folder = path.dirname(packageFile);
const APPLY = process.argv.includes("--apply");

const approvalFile = path.join(
  folder,
  "Day5_Explicit_Publication_Approval.json"
);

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

function save(file, value) {
  fs.writeFileSync(
    file,
    JSON.stringify(value, null, 2) + "\n",
    { encoding: "utf8", flag: "wx" }
  );
}

const clean = value =>
  String(value ?? "").trim().toLowerCase();

assert.equal(hash(packageFile), PACKAGE_HASH);

const candidates = read(packageFile);

const excluded = read(
  path.join(folder, "Day5_Publication_Held.json")
);

assert.equal(candidates.length, EXPECTED);
assert.equal(excluded.length, STAGED - EXPECTED);

const employerReport = read(
  path.join(folder, "Day5_Employer_Approval_Review.json")
);

assert.equal(employerReport.length, 9);

const protectedFiles = [
  packageFile,
  "config/job-sources.json",
  "config/job-sources-expansion.json",
  "config/job-sources-phase2-candidates.json"
];

const originalHashes = protectedFiles.map(hash);

const prospects = read(protectedFiles[3]).sources;

assert.equal(prospects.length, 67);
assert.ok(prospects.every(s => s.enabled === false));

const registry = new Map(prospects.map(s => [
  clean(`${s.provider}:${s.token}`),
  s
]));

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

function normalizedUrl(raw) {

  try {

    const url = new URL(raw);

    if (url.protocol !== "https:") return "";

    const host =
      url.hostname === "boards.greenhouse.io"
        ? "job-boards.greenhouse.io"
        : url.hostname;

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

  const time = Date.parse(row.lastVerifiedAt);

  assert.ok(
    Number.isFinite(time) &&
    time <= Date.now() + 60000 &&
    Date.now() - time <= 86400000,
    `Current feed evidence expired: ${row.id}`
  );

  assert.equal(
    row.lastVerifiedAt,
    row.publicationReviewEvidence.reviewedAt
  );
}

const ids = new Set();
const sourceIds = new Set();
const urls = new Set();

const companyCounts = Object.create(null);
const countryCounts = Object.create(null);
const ownershipGroups = new Map();

const excludedIds = new Set(
  excluded.map(row => clean(row.id))
);

assert.equal(excludedIds.size, 5);

for (const row of candidates) {

  assert.equal(row.batchId, BATCH);
  assert.equal(row.publicationStatus, "not-published");
  assert.equal(row.productionApproved, false);
  assert.equal(row.employerOwnershipVerified, false);
  assert.equal(row.locationApprovalRequired, true);
  assert.equal(row.reviewStatus, "pending-manual-review");

  assert.ok(!("publishedAt" in row));

  assert.equal(
    row.publicationReviewStatus,
    "eligible-for-final-approval"
  );

  const evidence = row.publicationReviewEvidence;

  assert.ok(evidence);

  assert.equal(evidence.currentFeedConfirmed, true);
  assert.equal(evidence.officialUrlMatched, true);
  assert.equal(evidence.locationCountryMatched, true);
  assert.equal(evidence.ownershipRegistryMatched, true);

  assert.ok(
    Array.isArray(evidence.ownershipEvidence) &&
    evidence.ownershipEvidence.length > 0
  );

  assert.ok(
    Object.hasOwn(countries, row.countryCode)
  );

  assert.equal(
    row.country,
    countries[row.countryCode]
  );

  assert.equal(row.locationReviewStatus, "verified");

  assert.ok(row.id && row.title && row.company);
  assert.ok(row.companyKey && row.location);
  assert.ok(row.careerUrl && row.officialUrl);
  assert.equal(row.applicationUrl, row.officialUrl);

  const parts = row.sourceId.split(":");

  assert.equal(parts.length, 3);

  const [provider, token, jobId] = parts;

  const sourceKey = clean(`${provider}:${token}`);

  const source = registry.get(sourceKey);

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
    lever: ["jobs.lever.co", "jobs.eu.lever.co"],
    ashby: ["jobs.ashbyhq.com"]
  };

  for (const raw of [row.officialUrl, row.careerUrl]) {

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

  assert.equal(clean(segments[0]), clean(source.token));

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

  assert.equal(
    new URL(row.careerUrl).href,
    new URL(source.careerBoard).href
  );

  assertFresh(row);

  const id = clean(row.id);
  const sid = clean(row.sourceId);
  const url = normalizedUrl(row.officialUrl);

  assert.ok(!excludedIds.has(id));

  assert.ok(
    !ids.has(id) &&
    !sourceIds.has(sid) &&
    !urls.has(url),
    "Duplicate publication candidate"
  );

  ids.add(id);
  sourceIds.add(sid);
  urls.add(url);

  companyCounts[row.company] =
    (companyCounts[row.company] || 0) + 1;

  countryCounts[row.countryCode] =
    (countryCounts[row.countryCode] || 0) + 1;

  if (!ownershipGroups.has(sourceKey)) {

    ownershipGroups.set(sourceKey, {

      sourceKey,
      company: row.company,
      provider,
      token: source.token,
      careerUrl: row.careerUrl,
      candidates: 0,
      ownershipEvidence: evidence.ownershipEvidence
    });
  }

  ownershipGroups.get(sourceKey).candidates++;
}

assert.equal(ownershipGroups.size, 9);

let approval = null;

function validateApproval() {

  assert.ok(
    process.argv.includes("--confirm=595"),
    "Exact publication count confirmation required"
  );

  assert.ok(
    fs.existsSync(approvalFile),
    "Explicit approval file missing"
  );

  const approved = read(approvalFile);

  assert.equal(approved.batchId, BATCH);
  assert.equal(approved.packageHash, PACKAGE_HASH);
  assert.equal(approved.approvedCount, EXPECTED);

  assert.equal(
    approved.employerOwnershipApproved,
    true
  );

  assert.equal(
    approved.locationEvidenceApproved,
    true
  );

  assert.equal(
    approved.publicationAuthorised,
    true
  );

  assert.ok(
    typeof approved.approvedBy === "string" &&
    approved.approvedBy.trim()
  );

  const approvedAt = Date.parse(approved.approvedAt);

  assert.ok(
    Number.isFinite(approvedAt) &&
    approvedAt <= Date.now() + 60000 &&
    Date.now() - approvedAt <= 86400000
  );

  assert.ok(
    Array.isArray(approved.approvedCandidateIds)
  );

  assert.equal(
    approved.approvedCandidateIds.length,
    EXPECTED
  );

  const approvedIds = new Set(
    approved.approvedCandidateIds.map(clean)
  );

  assert.equal(approvedIds.size, EXPECTED);

  assert.ok(
    [...ids].every(id => approvedIds.has(id))
  );

  assert.ok(
    Array.isArray(approved.approvedEmployerSourceKeys)
  );

  const approvedEmployers = new Set(
    approved.approvedEmployerSourceKeys.map(clean)
  );

  assert.equal(approvedEmployers.size, 9);

  assert.ok(
    [...ownershipGroups.keys()].every(
      key => approvedEmployers.has(key)
    )
  );

  return approved;
}

if (APPLY) {
  approval = validateApproval();
  protectedFiles.push(approvalFile);
  originalHashes.push(hash(approvalFile));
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
  appName: "PDS-Phase2-Day5-ControlledPublication"
});

const publicFilter = {
  publicationStatus: { $ne: "not-published" },
  locationReviewStatus: { $ne: "needs-review" },
  status: { $nin: ["closed", "expired"] }
};

function matchesCandidate(row) {

  return (
    ids.has(clean(row.id)) ||
    sourceIds.has(clean(row.sourceId)) ||
    [
      row.officialUrl,
      row.applicationUrl,
      row.url
    ].some(raw => urls.has(normalizedUrl(raw)))
  );
}

async function checkCollisions(collection, filter, session) {

  const options = {
    projection: {
      id: 1,
      sourceId: 1,
      officialUrl: 1,
      applicationUrl: 1,
      url: 1
    }
  };

  if (session) options.session = session;

  let scanned = 0;
  let collisions = 0;

  for await (const row of collection.find(filter, options)) {

    scanned++;

    if (matchesCandidate(row)) collisions++;
  }

  return { scanned, collisions };
}

async function inspectStaging(staging, session) {

  const options = session ? { session } : {};

  const rows = await staging.find(
    { batchId: BATCH },
    options
  ).toArray();

  assert.equal(rows.length, STAGED);

  const map = new Map();

  for (const row of rows) {

    const id = clean(row.id);

    assert.ok(!map.has(id));

    assert.equal(row.publicationStatus, "not-published");
    assert.equal(row.stagingStatus, "staged");
    assert.equal(row.stagingApproved, true);
    assert.equal(row.productionApproved, false);
    assert.equal(row.employerOwnershipVerified, false);
    assert.equal(row.locationApprovalRequired, true);
    assert.equal(row.reviewStatus, "pending-manual-review");

    assert.ok(!("publishedAt" in row));

    assert.equal(
      row.stagingAuthorisation?.approvedPackageHash,
      STAGING_HASH
    );

    assert.equal(
      row.stagingAuthorisation?.publicationAuthorised,
      false
    );

    map.set(id, row);
  }

  for (const candidate of candidates) {

    const row = map.get(clean(candidate.id));

    assert.ok(row);

    // Reverification metadata is newer than the
    // corresponding immutable staging record.

    const refreshedFields = new Set([
      "stagingStatus",
      "stagingApproved",
      "lastVerifiedAt",
      "lastSeenAt",
      "publicationReviewStatus",
      "publicationReviewEvidence"
    ]);

    for (const field of Object.keys(candidate)) {

      if (refreshedFields.has(field)) continue;

      assert.deepEqual(
        row[field],
        candidate[field],
        `Staging mismatch: ${field} / ${candidate.id}`
      );
    }
  }

  for (const id of excludedIds) {
    assert.ok(map.has(id));
    assert.ok(!ids.has(id));
  }

  return map;
}

function assertProtectedFiles() {

  protectedFiles.forEach((file, i) => {

    assert.equal(
      hash(file),
      originalHashes[i],
      "Protected file changed"
    );
  });
}

async function main() {

  let committed = false;

  await client.connect();

  try {

    const db = client.db(dbName);

    const live = db.collection("job_listings");

    const staging = db.collection(
      "job_listing_import_staging"
    );

    const baseline = {

      live: await live.countDocuments({}),

      staging: await staging.countDocuments({}),

      publicEligible:
        await live.countDocuments(publicFilter)
    };

    console.log("\n===== CURRENT DATABASE BASELINE =====");
    console.table(baseline);

    const stagedMap = await inspectStaging(staging);

    const liveCheck = await checkCollisions(live, {});

    const stagingCheck = await checkCollisions(
      staging,
      { batchId: { $ne: BATCH } }
    );

    assert.equal(liveCheck.collisions, 0);
    assert.equal(stagingCheck.collisions, 0);

    assertProtectedFiles();

    console.log("Staging integrity: PASSED");
    console.log("Database duplicate checks: PASSED");

    const timestamp = new Date()
      .toISOString()
      .replace(/[:.]/g, "-");

    const output = path.join(
      "global-job-audit",
      "phase2-day5-publication-" + timestamp
    );

    fs.mkdirSync(output, { recursive: true });

    // Export underlying evidence for human review.

    const ownershipChecklist =
      [...ownershipGroups.values()].map(group => ({
        ...group,
        formalApprovalStatus: APPLY
          ? "approved-by-operator"
          : "pending"
      }));

    const locationChecklist = candidates.map(row => ({

      id: row.id,
      company: row.company,
      title: row.title,

      officialUrl: row.officialUrl,

      countryCode: row.countryCode,
      country: row.country,
      originalLocation: row.location,
      locationLabel: row.locationLabel,

      locationMethod:
        row.publicationReviewEvidence.locationMethod,

      reviewedAt: row.lastVerifiedAt,

      formalApprovalStatus: APPLY
        ? "approved-by-operator"
        : "pending"
    }));

    save(
      path.join(output, "Employer_Ownership_Checklist.json"),
      ownershipChecklist
    );

    save(
      path.join(output, "Candidate_Location_Checklist.json"),
      locationChecklist
    );

    save(
      path.join(output, "Excluded_Five_Vacancies.json"),
      excluded
    );

    console.log("\n===== EMPLOYER APPROVAL INVENTORY =====");
    console.table(companyCounts);

    console.log("\n===== COUNTRY APPROVAL INVENTORY =====");
    console.table(countryCounts);

    if (!APPLY) {

      const summary = {

        mode: "FINAL_PUBLICATION_DRY_RUN",

        batchId: BATCH,
        packageHash: PACKAGE_HASH,

        candidatesReviewed: EXPECTED,
        stagedRecordsVerified: stagedMap.size,

        employers: ownershipGroups.size,

        locationRecordsForApproval:
          locationChecklist.length,

        excludedFromPublication: 5,

        liveDuplicateCollisions:
          liveCheck.collisions,

        otherStagingDuplicateCollisions:
          stagingCheck.collisions,

        productionRecordsBefore: baseline.live,

        projectedProductionRecords:
          baseline.live + EXPECTED,

        currentPublicEligible:
          baseline.publicEligible,

        projectedPublicEligible:
          baseline.publicEligible + EXPECTED,

        formalOwnershipApprovals: 0,
        formalLocationApprovals: 0,

        publicationAuthorised: false,

        databaseWrites: 0,
        jobsPublished: 0
      };

      save(
        path.join(output, "Final_Publication_Dry_Run.json"),
        summary
      );

      console.log("\n===== FINAL DRY RUN SUMMARY =====");
      console.log(JSON.stringify(summary, null, 2));

      console.log("\nReports:", output);

      console.log("DATABASE WRITES: ZERO");
      console.log("JOBS PUBLISHED: ZERO");
      console.log("FORMAL APPROVAL: PENDING");

      return;
    }

    // This section cannot execute in dry-run mode.

    assert.ok(approval);
    assertProtectedFiles();
    candidates.forEach(assertFresh);

    const backupDirectory = path.join(
      process.env.LOCALAPPDATA,
      "PDS-Phase2-Backups"
    );

    fs.mkdirSync(backupDirectory, {
      recursive: true
    });

    const backupPath = path.join(
      backupDirectory,
      `PDS_Phase2_PrePublish_${timestamp}.json`
    );

    const backup = {

      generatedAt: new Date().toISOString(),

      database: dbName,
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
      baseline.live
    );

    assert.equal(
      backup.collections.job_listing_import_staging.length,
      baseline.staging
    );

    fs.writeFileSync(
      backupPath,
      BSON.EJSON.stringify(
        backup, null, 2, { relaxed: false }
      ),
      { encoding: "utf8", flag: "wx" }
    );

    const backupHash = hash(backupPath);

    const parsed = BSON.EJSON.parse(
      fs.readFileSync(backupPath, "utf8"),
      { relaxed: false }
    );

    assert.equal(
      parsed.collections.job_listings.length,
      baseline.live
    );

    assert.equal(
      parsed.collections.job_listing_import_staging.length,
      baseline.staging
    );

    console.log("Backup:", backupPath);
    console.log("Backup SHA256:", backupHash);

    assertProtectedFiles();

    const now = new Date();

    const idList = candidates.map(row => row.id);

    const approvalAudit = {

      approvedBy: approval.approvedBy,

      approvedAt: approval.approvedAt,

      approvedPackageHash: PACKAGE_HASH,

      ownershipEvidenceAccepted: true,

      locationEvidenceAccepted: true,

      publicationAuthorised: true
    };

    // Explicit production field allowlist.

    const productionFields = [

      "id", "title", "company", "companyKey",

      "category", "type",

      "location", "locationLabel",

      "countryCode", "country", "state", "city",

      "workMode", "experienceLevel",

      "experienceMinYears", "experienceMaxYears",

      "salaryMin", "salaryMax",

      "salaryCurrency", "salaryPeriod",

      "skills", "visaSponsorship",

      "remoteEligibleCountries", "workAuthorization",

      "officialUrl", "applicationUrl", "careerUrl",

      "source", "sourceId", "sourceJobId",

      "postedAt", "firstSeenAt",

      "lastSeenAt", "lastVerifiedAt",

      "locationReviewStatus",

      "verificationStatus", "verificationEvidence",

      "publicationReviewEvidence",

      "batchId", "stagingBatch", "discoveryBatch"
    ];

    const liveDocuments = candidates.map(row => ({

      ...Object.fromEntries(
        productionFields
          .filter(field => field in row)
          .map(field => [field, row[field]])
      ),

      createdAt: now,

      updatedAt: now,

      stagedAt:
        stagedMap.get(clean(row.id)).stagedAt,

      publishedAt: now,

      status: "active",

      publicationStatus: "published",

      reviewStatus: "approved",

      auditStatus: "approved",

      employerOwnershipVerified: true,

      locationApprovalRequired: false,

      productionApproved: true,

      publicationApproval: approvalAudit
    }));

    assert.equal(liveDocuments.length, EXPECTED);

    const session = client.startSession();

    try {

      await session.withTransaction(async () => {

        assertProtectedFiles();
        candidates.forEach(assertFresh);

        const currentApproval = validateApproval();

        assert.deepEqual(currentApproval, approval);

        await inspectStaging(staging, session);

        const liveCollision = await checkCollisions(
          live, {}, session
        );

        const stageCollision = await checkCollisions(
          staging,
          { batchId: { $ne: BATCH } },
          session
        );

        assert.equal(liveCollision.collisions, 0);
        assert.equal(stageCollision.collisions, 0);

        // Insert only the approved 595 production records.

        const inserted = await live.insertMany(
          liveDocuments,
          {
            ordered: true,
            session
          }
        );

        assert.equal(inserted.insertedCount, EXPECTED);

        // Update only the corresponding staging records.

        const updated = await staging.updateMany(
          {

            batchId: BATCH,

            id: { $in: idList },

            publicationStatus: "not-published",

            productionApproved: false
          },
          {
            $set: {

              publicationStatus: "published",

              reviewStatus: "approved",

              stagingStatus: "published",

              auditStatus: "approved",

              employerOwnershipVerified: true,

              locationApprovalRequired: false,

              productionApproved: true,

              publicationApproval: approvalAudit,

              publishedAt: now,

              updatedAt: now
            }
          },
          { session }
        );

        assert.equal(updated.modifiedCount, EXPECTED);

        const published = await live.countDocuments(
          {
            batchId: BATCH,
            id: { $in: idList },
            publicationStatus: "published",
            status: "active"
          },
          { session }
        );

        assert.equal(published, EXPECTED);

        const held = await staging.countDocuments(
          {
            batchId: BATCH,
            id: {
              $in: excluded.map(row => row.id)
            },
            publicationStatus: "not-published",
            productionApproved: false
          },
          { session }
        );

        assert.equal(held, 5);

      }, {

        readConcern: { level: "snapshot" },

        writeConcern: { w: "majority" },

        readPreference: "primary"
      });

      committed = true;

    } finally {

      await session.endSession();
    }

    const liveAfter = await live.countDocuments({});

    const stagingAfter =
      await staging.countDocuments({});

    const publicAfter =
      await live.countDocuments(publicFilter);

    const verifiedPublished = await live.countDocuments({
      batchId: BATCH,
      id: { $in: idList },
      publicationStatus: "published",
      productionApproved: true
    });

    const excludedStillHeld = await staging.countDocuments({
      batchId: BATCH,
      id: { $in: excluded.map(row => row.id) },
      publicationStatus: "not-published",
      productionApproved: false
    });

    const excludedLiveCollisions =
      await live.countDocuments({

        id: {
          $in: excluded.map(row => row.id)
        }
      });

    const validationPassed =

      verifiedPublished === EXPECTED &&

      excludedStillHeld === 5 &&

      excludedLiveCollisions === 0 &&

      liveAfter === baseline.live + EXPECTED &&

      stagingAfter === baseline.staging &&

      publicAfter === baseline.publicEligible + EXPECTED;

    const summary = {

      mode: "AUTHORISED_PUBLICATION",

      batchId: BATCH,

      packageHash: PACKAGE_HASH,

      published: EXPECTED,

      stagingRecordsUpdated: EXPECTED,

      verifiedPublished,

      excludedStillHeld,

      excludedLiveCollisions,

      liveRecordsBefore: baseline.live,
      liveRecordsAfter: liveAfter,

      stagingRecordsBefore: baseline.staging,
      stagingRecordsAfter: stagingAfter,

      publicEligibleBefore: baseline.publicEligible,
      publicEligibleAfter: publicAfter,

      existingProductionRecordsOverwritten: 0,

      productionSourcesEnabled: 0,

      backupPath,
      backupHash,

      transactionCommitted: committed,

      validationPassed
    };

    save(
      path.join(output, "Publication_Apply_Report.json"),
      summary
    );

    console.log("\n===== PUBLICATION RESULT =====");
    console.log(JSON.stringify(summary, null, 2));

    assert.ok(
      validationPassed,
      "Post-publication review required. Do not retry."
    );

    console.log("AUTHORISED PUBLICATION PASSED");

  } catch (error) {

    if (APPLY) {

      console.error(
        committed
          ? "Transaction committed. Do not rerun."
          : "Commit not confirmed. Inspect batch before retrying."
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