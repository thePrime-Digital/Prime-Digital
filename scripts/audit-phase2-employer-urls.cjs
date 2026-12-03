"use strict";

const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const folder = process.argv[2];

const protectedFiles = [
  "config/job-sources.json",
  "config/job-sources-expansion.json",
  "config/job-sources-phase2-candidates.json",
  "scripts/discover-global-phase2.mjs"
];

function hash(file) {
  return crypto.createHash("sha256")
    .update(fs.readFileSync(file))
    .digest("hex");
}

const originalHashes =
  protectedFiles.map(hash);

const results = JSON.parse(
  fs.readFileSync(
    path.join(
      folder,
      "Employer_All_Results.json"
    ),
    "utf8"
  ).replace(/^\uFEFF/, "")
);

const targets = results.filter(
  source =>
    source.status ===
    "feed-url-review-required"
);

assert.ok(
  targets.length > 0,
  "No URL-review sources found"
);

const allowedProviders = new Set([
  "greenhouse",
  "lever",
  "ashby"
]);

const standardHosts = {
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

const delay = ms =>
  new Promise(resolve =>
    setTimeout(resolve, ms)
  );

function getEndpoint(source) {

  assert.ok(
    allowedProviders.has(source.provider)
  );

  assert.ok(
    /^[a-zA-Z0-9_-]+$/.test(source.token)
  );

  const token =
    encodeURIComponent(source.token);

  switch (source.provider) {

    case "greenhouse":
      return (
        "https://boards-api.greenhouse.io/v1/boards/" +
        token + "/jobs"
      );

    case "lever":
      return (
        "https://api.lever.co/v0/postings/" +
        token +
        "?mode=json&limit=100&skip=0"
      );

    case "ashby":
      return (
        "https://api.ashbyhq.com/posting-api/job-board/" +
        token
      );
  }
}

async function getFeed(source) {

  const response = await fetch(
    getEndpoint(source),
    {
      method: "GET",

      headers: {
        Accept: "application/json",
        "User-Agent":
          "PDS-JobConnect-URL-Audit/2.0"
      },

      redirect: "error",

      signal:
        AbortSignal.timeout(20000)
    }
  );

  if (!response.ok) {

    if (response.body) {
      await response.body.cancel();
    }

    throw new Error(
      "HTTP " + response.status
    );
  }

  const data = await response.json();

  const jobs =
    source.provider === "lever"
      ? data
      : data.jobs;

  assert.ok(Array.isArray(jobs));

  return source.provider === "ashby"
    ? jobs.filter(job => job.isListed !== false)
    : jobs;
}

function fields(source, job) {

  if (source.provider === "greenhouse") {

    return {
      id: job.id,
      title: job.title,
      location: job.location?.name,
      url: job.absolute_url
    };
  }

  if (source.provider === "lever") {

    return {
      id: job.id,
      title: job.text,
      location: job.categories?.location,
      url: job.hostedUrl
    };
  }

  return {
    id: job.id,
    title: job.title,
    location: job.location,
    url: job.jobUrl
  };
}

function inspect(source, rawUrl) {

  try {

    const url = new URL(rawUrl);

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port
    ) {
      return {
        host: url.hostname,
        classification: "unsafe-url"
      };
    }

    const segments =
      url.pathname.split("/").filter(Boolean);

    const standard =
      standardHosts[source.provider]
        .includes(url.hostname);

    const sameToken =
      String(segments[0] ?? "")
        .toLowerCase() ===
      source.token.toLowerCase();

    let classification =
      "custom-domain-review";

    if (standard && sameToken) {
      classification =
        "standard-ats-url";
    } else if (standard) {
      classification =
        "ats-token-or-path-mismatch";
    }

    return {

      host: url.hostname,

      firstPathSegment:
        segments[0] ?? "",

      queryKeys:
        [...url.searchParams.keys()],

      classification
    };

  } catch {

    return {
      host: "",
      classification: "invalid-url"
    };
  }
}

async function main() {

  const audits = [];

  console.log(
    "Sources requiring URL audit:",
    targets.length
  );

  for (const source of targets) {

    console.log(
      "\n===== " +
      source.company.toUpperCase() +
      " ====="
    );

    try {

      const jobs = await getFeed(source);

      const rows = jobs.map(job => {

        const record = fields(source, job);

        return {
          ...record,
          ...inspect(source, record.url)
        };
      });

      const hosts = {};
      const classifications = {};

      for (const row of rows) {

        const host =
          row.host || "(missing)";

        hosts[host] =
          (hosts[host] || 0) + 1;

        classifications[row.classification] =
          (classifications[row.classification] || 0) + 1;
      }

      const uniquePatterns = new Map();

      for (const row of rows) {

        const key =
          row.host + "|" +
          row.classification;

        if (!uniquePatterns.has(key)) {
          uniquePatterns.set(key, row);
        }
      }

      const samples =
        [...uniquePatterns.values()];

      const audit = {

        company: source.company,
        provider: source.provider,
        token: source.token,

        observedJobs: jobs.length,

        hosts,
        classifications,
        samples,

        ownershipVerified: false,
        approvedDomains: [],
        enabled: false,

        approvalStatus:
          "pending-employer-ownership-review"
      };

      audits.push(audit);

      console.log(
        "Observed vacancies:",
        jobs.length
      );

      console.log("\nApplication domains:");
      console.table(hosts);

      console.log("\nURL classifications:");
      console.table(classifications);

      console.log("\nRepresentative URLs:");

      console.log(
        JSON.stringify(samples, null, 2)
      );

    } catch (error) {

      audits.push({
        company: source.company,
        provider: source.provider,
        token: source.token,
        enabled: false,
        ownershipVerified: false,
        error: error.message
      });

      console.log(
        "REVIEW REQUIRED:",
        error.message
      );
    }

    await delay(1000);
  }

  protectedFiles.forEach((file, index) => {

    assert.equal(
      hash(file),
      originalHashes[index],
      "Protected file unexpectedly changed"
    );
  });

  const successful =
    audits.filter(row => !row.error);

  const failed =
    audits.filter(row => row.error);

  const summary = {

    sourcesAudited: audits.length,

    successfulAudits: successful.length,

    failedAudits: failed.length,

    observedVacancies:
      successful.reduce(
        (sum, row) =>
          sum + row.observedJobs,
        0
      ),

    customDomainEntries:
      successful.reduce(
        (sum, row) =>
          sum +
          (row.classifications[
            "custom-domain-review"
          ] || 0),
        0
      ),

    atsPathMismatchEntries:
      successful.reduce(
        (sum, row) =>
          sum +
          (row.classifications[
            "ats-token-or-path-mismatch"
          ] || 0),
        0
      ),

    newlyApprovedDomains: 0,
    newlyEnabledSources: 0,
    databaseConnections: 0,
    databaseWrites: 0,
    jobsPublished: 0
  };

  const output = path.join(
    folder,
    "Employer_URL_Audit-" +
    new Date().toISOString()
      .replace(/[:.]/g, "-") +
    ".json"
  );

  fs.writeFileSync(
    output,

    JSON.stringify(
      {
        summary,
        audits
      },
      null,
      2
    ) + "\n",

    {
      encoding: "utf8",
      flag: "wx"
    }
  );

  console.log("\n===== URL AUDIT SUMMARY =====");

  console.table(summary);

  console.log("\n===== EMPLOYER DOMAIN INVENTORY =====");

  console.table(
    successful.flatMap(row =>
      Object.entries(row.hosts).map(
        ([host, count]) => ({
          company: row.company,
          applicationDomain: host,
          observedJobs: count
        })
      )
    )
  );

  console.log("\nReport:", output);

  console.log(
    "Protected registries and discovery engine unchanged."
  );

  console.log(
    "Employer ownership verification pending."
  );

  if (failed.length) {
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});