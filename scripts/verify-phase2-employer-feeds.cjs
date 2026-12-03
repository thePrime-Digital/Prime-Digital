"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");

const REGISTRY =
  "config/job-sources-phase2-candidates.json";

const CONCURRENCY = 3;
const TIMEOUT = 20000;
const MAX_ATTEMPTS = 2;

const protectedFiles = [
  "config/job-sources.json",
  "config/job-sources-expansion.json",
  REGISTRY
];

function hash(file) {
  return crypto.createHash("sha256")
    .update(fs.readFileSync(file))
    .digest("hex");
}

const originalHashes =
  protectedFiles.map(hash);

const registry = JSON.parse(
  fs.readFileSync(REGISTRY, "utf8")
    .replace(/^\uFEFF/, "")
);

assert.ok(Array.isArray(registry.sources));

assert.ok(
  registry.sources.every(
    source => source.enabled === false
  ),
  "All prospective sources must remain disabled"
);

const sources = registry.sources;

const delay = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

function endpoint(source) {

  const token = source.token;

  if (!/^[a-zA-Z0-9_-]+$/.test(token)) {
    throw new Error("Invalid source token");
  }

  const encoded = encodeURIComponent(token);

  switch (source.provider) {

    case "greenhouse":
      return (
        "https://boards-api.greenhouse.io/v1/boards/" +
        encoded + "/jobs"
      );

    case "lever":
      return (
        "https://api.lever.co/v0/postings/" +
        encoded + "?mode=json&limit=100&skip=0"
      );

    case "ashby":
      return (
        "https://api.ashbyhq.com/posting-api/job-board/" +
        encoded
      );

    default:
      throw new Error("Unsupported provider");
  }
}

async function request(url) {

  for (
    let attempt = 1;
    attempt <= MAX_ATTEMPTS;
    attempt++
  ) {

    try {

      const response = await fetch(url, {
        method: "GET",

        headers: {
          Accept: "application/json",
          "User-Agent": "PDS-JobConnect-Verification/2.0"
        },

        redirect: "error",

        signal:
          AbortSignal.timeout(TIMEOUT)
      });

      if (
        response.status === 429 ||
        response.status >= 500
      ) {

        if (attempt < MAX_ATTEMPTS) {

          if (response.body) {
            await response.body.cancel();
          }

          const retryAfter =
            Number(response.headers.get("retry-after"));

          await delay(
            Math.min(
              30000,
              Math.max(
                3000,
                Number.isFinite(retryAfter)
                  ? retryAfter * 1000
                  : 3000
              )
            )
          );

          continue;
        }
      }

      if (!response.ok) {

        if (response.body) {
          await response.body.cancel();
        }

        return {
          ok: false,
          httpStatus: response.status
        };
      }

      let data;

      try {
        data = await response.json();
      } catch {
        return {
          ok: false,
          httpStatus: response.status,
          invalidJson: true
        };
      }

      return {
        ok: true,
        httpStatus: response.status,
        data
      };

    } catch (error) {

      if (attempt === MAX_ATTEMPTS) {
        return {
          ok: false,
          httpStatus: null,
          error: error.message
        };
      }

      await delay(3000);
    }
  }
}

function extractJobs(provider, data) {

  if (provider === "lever") {

    if (!Array.isArray(data)) {
      throw new Error("Invalid Lever response");
    }

    return data;
  }

  if (!Array.isArray(data?.jobs)) {
    throw new Error(
      "Unexpected " + provider + " response"
    );
  }

  if (provider === "ashby") {
    return data.jobs.filter(
      job => job.isListed !== false
    );
  }

  return data.jobs;
}

function jobTitle(provider, job) {
  return String(
    provider === "lever"
      ? job.text ?? ""
      : job.title ?? ""
  ).trim();
}

function jobLocation(provider, job) {

  if (provider === "greenhouse") {
    return job.location?.name ?? "";
  }

  if (provider === "lever") {
    return job.categories?.location ?? "";
  }

  return job.location ?? "";
}

function jobUrl(provider, job) {

  if (provider === "greenhouse") {
    return job.absolute_url ?? "";
  }

  if (provider === "lever") {
    return job.hostedUrl ?? "";
  }

  return job.jobUrl ?? "";
}

function validateBoardUrl(source, rawUrl) {

  try {

    const url = new URL(rawUrl);

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port
    ) {
      return false;
    }

    const hosts = {
      greenhouse: [
        "boards.greenhouse.io",
        "job-boards.greenhouse.io"
      ],
      lever: [
        "jobs.lever.co",
        "jobs.eu.lever.co"
      ],
      ashby: [
        "jobs.ashbyhq.com"
      ]
    };

    const firstSegment =
      url.pathname.split("/").filter(Boolean)[0];

    return (
      hosts[source.provider].includes(url.hostname) &&
      String(firstSegment ?? "").toLowerCase() ===
        source.token.toLowerCase()
    );

  } catch {
    return false;
  }
}

async function verify(source) {

  const base = {
    company: source.company,
    provider: source.provider,
    token: source.token,
    targetCountries: source.targetCountries,
    enabled: false,
    ownershipVerified: false,
    approvalStatus: "pending-manual-approval",
    checkedAt: new Date().toISOString()
  };

  const url = endpoint(source);

  const response = await request(url);

  if (!response.ok) {

    let status = "feed-unavailable";

    if (response.invalidJson) {
      status = "invalid-response";
    } else if (
      response.httpStatus === 404 ||
      response.httpStatus === 410
    ) {
      status = "board-not-found";
    } else if (
      response.httpStatus === 429 ||
      response.httpStatus === null ||
      response.httpStatus >= 500
    ) {
      status = "temporary-failure";
    }

    return {
      ...base,
      endpoint: url,
      status,
      httpStatus: response.httpStatus,
      error: response.error ?? null,
      jobsObserved: 0
    };
  }

  try {

    const jobs = extractJobs(
      source.provider,
      response.data
    );

    const usable = jobs.filter(job =>
      jobTitle(source.provider, job) &&
      validateBoardUrl(
        source,
        jobUrl(source.provider, job)
      )
    );

    const sample = usable.slice(0, 5).map(job => ({
      title: jobTitle(source.provider, job),
      location: jobLocation(source.provider, job),
      officialUrl: jobUrl(source.provider, job)
    }));

    let status = "accessible-with-jobs";

    if (!jobs.length) {
      status = "accessible-empty";
    } else if (!usable.length) {
      status = "feed-url-review-required";
    }

    return {
      ...base,

      endpoint: url,

      status,

      httpStatus: response.httpStatus,

      jobsObserved: jobs.length,

      usableBoardUrls: usable.length,

      urlsRequiringReview:
        jobs.length - usable.length,

      possibleAdditionalPages:
        source.provider === "lever" &&
        jobs.length >= 100,

      sample
    };

  } catch (error) {

    return {
      ...base,
      endpoint: url,
      status: "invalid-response",
      httpStatus: response.httpStatus,
      jobsObserved: 0,
      error: error.message
    };
  }
}

async function main() {

  console.log("\nProspective sources:", sources.length);
  console.log("Concurrent workers:", CONCURRENCY);
  console.log("Registry mode: DISABLED PROSPECTS ONLY");
  console.log("Database connection: NONE");

  const queue = [...sources];
  const results = [];

  async function worker() {

    while (queue.length) {

      const source = queue.shift();

      let result;

      try {
        result = await verify(source);
      } catch (error) {

        result = {
          company: source.company,
          provider: source.provider,
          token: source.token,
          status: "verification-error",
          enabled: false,
          ownershipVerified: false,
          jobsObserved: 0,
          error: error.message
        };
      }

      results.push(result);

      console.log(
        "[" + results.length + "/" + sources.length + "]",
        result.company,
        "|", result.status,
        "| Observed jobs:", result.jobsObserved
      );

      await delay(500);
    }
  }

  await Promise.all(
    Array.from(
      { length: CONCURRENCY },
      () => worker()
    )
  );

  results.sort((a, b) =>
    a.company.localeCompare(b.company)
  );

  const accessible = results.filter(
    row => row.status === "accessible-with-jobs"
  );

  const empty = results.filter(
    row => row.status === "accessible-empty"
  );

  const review = results.filter(row =>
    ![
      "accessible-with-jobs",
      "accessible-empty"
    ].includes(row.status)
  );

  const distribution = {};

  for (const result of results) {

    distribution[result.status] =
      (distribution[result.status] || 0) + 1;
  }

  const summary = {

    totalProspects: sources.length,

    checkedSources: results.length,

    accessibleWithJobs: accessible.length,

    accessibleEmpty: empty.length,

    requiringFurtherReview: review.length,

    observedFeedEntries:
      results.reduce(
        (total, row) =>
          total + (row.jobsObserved || 0),
        0
      ),

    usableBoardUrlEntries:
      results.reduce(
        (total, row) =>
          total + (row.usableBoardUrls || 0),
        0
      ),

    employerOwnershipVerified: 0,

    newlyEnabledSources: 0,

    databaseConnections: 0,

    databaseWrites: 0,

    jobsPublished: 0,

    statusDistribution: distribution
  };

  assert.equal(
    results.length,
    sources.length
  );

  assert.ok(
    results.every(
      row => row.enabled === false
    )
  );

  // Confirm all registries remain unchanged.

  protectedFiles.forEach((file, index) => {

    assert.equal(
      hash(file),
      originalHashes[index]
    );
  });

  const runId = new Date()
    .toISOString()
    .replace(/[:.]/g, "-");

  const output = path.join(
    "global-job-audit",
    "phase2-employer-verification-" + runId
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

  save("Employer_All_Results.json", results);
  save("Employer_Accessible_Feeds.json", accessible);
  save("Employer_Empty_Feeds.json", empty);
  save("Employer_Review_Required.json", review);
  save("Employer_Verification_Summary.json", summary);

  console.log("\n===== ACCESSIBLE EMPLOYER FEEDS =====");

  console.table(
    accessible.map(row => ({
      company: row.company,
      provider: row.provider,
      observedJobs: row.jobsObserved,
      usableUrls: row.usableBoardUrls
    }))
  );

  console.log("\n===== SOURCES REQUIRING REVIEW =====");

  console.table(
    review.map(row => ({
      company: row.company,
      provider: row.provider,
      status: row.status,
      httpStatus: row.httpStatus,
      error: row.error ?? ""
    }))
  );

  console.log("\n===== VERIFICATION STATUS DISTRIBUTION =====");

  console.table(distribution);

  console.log("\n===== EMPLOYER VERIFICATION SUMMARY =====");

  console.log(
    JSON.stringify(summary, null, 2)
  );

  console.log("\nReports:", output);

  console.log(
    "All active and prospective registries unchanged."
  );

  console.log(
    "Employer ownership verification remains pending."
  );

  console.log(
    "Database writes: ZERO"
  );

  console.log(
    "Jobs published: ZERO"
  );
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});