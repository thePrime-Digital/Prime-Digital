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

function hash(file) {
  return crypto.createHash("sha256")
    .update(fs.readFileSync(file))
    .digest("hex");
}

const originalHashes =
  protectedFiles.map(hash);

function read(file) {
  return JSON.parse(
    fs.readFileSync(file, "utf8")
      .replace(/^\uFEFF/, "")
  );
}

const results = read(
  path.join(
    folder,
    "Employer_All_Results.json"
  )
);

const targets = results.filter(
  row => row.status === "board-not-found"
);

assert.ok(
  targets.length > 0,
  "No unavailable employer boards found"
);

const activeSources = [
  ...read(protectedFiles[0]).sources,
  ...read(protectedFiles[1]).sources
];

const prospects =
  read(protectedFiles[2]).sources;

assert.ok(
  prospects.every(
    source => source.enabled === false
  )
);

function identity(provider, token) {

  return (
    provider.toLowerCase() +
    ":" +
    token.toLowerCase()
  );
}

const activeKeys = new Set(
  activeSources.map(source =>
    identity(
      source.provider,
      source.token
    )
  )
);

const knownProspects = new Map(
  prospects.map(source => [
    identity(
      source.provider,
      source.token
    ),
    source.company
  ])
);

const delay = ms =>
  new Promise(resolve =>
    setTimeout(resolve, ms)
  );

const CONCURRENCY = 2;

let networkRequests = 0;

function buildAlternatives(source) {

  assert.ok(
    /^[a-zA-Z0-9_-]+$/.test(source.token)
  );

  const token =
    encodeURIComponent(source.token);

  const alternatives = [

    {
      provider: "greenhouse",
      region: "global",
      token: source.token,
      endpoint:
        "https://boards-api.greenhouse.io/v1/boards/" +
        token + "/jobs"
    },

    {
      provider: "lever",
      region: "global",
      token: source.token,
      endpoint:
        "https://api.lever.co/v0/postings/" +
        token + "?mode=json&limit=5"
    },

    {
      provider: "lever",
      region: "eu",
      token: source.token,
      endpoint:
        "https://api.eu.lever.co/v0/postings/" +
        token + "?mode=json&limit=5"
    },

    {
      provider: "ashby",
      region: "global",
      token: source.token,
      endpoint:
        "https://api.ashbyhq.com/posting-api/job-board/" +
        token
    }
  ];

  return alternatives.filter(candidate => {

    // Do not repeat the original failed endpoint.

    if (
      candidate.provider === source.provider &&
      candidate.region === "global"
    ) {
      return false;
    }

    return true;
  });
}

function extractJobs(provider, data) {

  if (provider === "lever") {

    if (!Array.isArray(data)) {
      throw new Error(
        "Unexpected Lever response"
      );
    }

    return data;
  }

  if (!Array.isArray(data?.jobs)) {
    throw new Error(
      "Unexpected ATS response"
    );
  }

  if (provider === "ashby") {
    return data.jobs.filter(
      job => job.isListed !== false
    );
  }

  return data.jobs;
}

function mapJob(provider, job) {

  if (provider === "greenhouse") {

    return {
      id: job.id,
      title: job.title,
      location: job.location?.name,
      url: job.absolute_url
    };
  }

  if (provider === "lever") {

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

function validateSample(candidate, job) {

  try {

    const url = new URL(job.url);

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

    const segment =
      url.pathname
        .split("/")
        .filter(Boolean)[0];

    return (

      Boolean(job.title) &&

      hosts[candidate.provider]
        .includes(url.hostname) &&

      String(segment ?? "")
        .toLowerCase() ===
      candidate.token.toLowerCase()
    );

  } catch {

    return false;
  }
}

async function probe(source, candidate) {

  const base = {

    company: source.company,

    originalProvider:
      source.provider,

    originalToken:
      source.token,

    candidateProvider:
      candidate.provider,

    candidateToken:
      candidate.token,

    region:
      candidate.region,

    endpoint:
      candidate.endpoint,

    enabled: false,

    ownershipVerified: false,

    approvalStatus:
      "pending-manual-approval",

    checkedAt:
      new Date().toISOString()
  };

  const key = identity(
    candidate.provider,
    candidate.token
  );

  if (activeKeys.has(key)) {

    return {
      ...base,
      status: "existing-active-source-conflict",
      jobsObserved: 0
    };
  }

  const knownCompany =
    knownProspects.get(key);

  if (
    knownCompany &&
    knownCompany !== source.company
  ) {

    return {
      ...base,
      status: "existing-prospect-conflict",
      conflictingCompany: knownCompany,
      jobsObserved: 0
    };
  }

  try {

    networkRequests++;

    const response = await fetch(
      candidate.endpoint,
      {
        method: "GET",

        headers: {
          Accept: "application/json",
          "User-Agent":
            "PDS-JobConnect-Board-Recovery/2.0"
        },

        redirect: "error",

        signal:
          AbortSignal.timeout(15000)
      }
    );

    if (!response.ok) {

      if (response.body) {
        await response.body.cancel();
      }

      return {

        ...base,

        httpStatus: response.status,

        status:

          response.status === 404
            ? "board-not-found"

            : response.status === 429 ||
              response.status >= 500
              ? "temporary-failure"

              : "feed-unavailable",

        jobsObserved: 0
      };
    }

    const data =
      await response.json();

    const jobs =
      extractJobs(
        candidate.provider,
        data
      );

    const mapped = jobs.map(job =>
      mapJob(candidate.provider, job)
    );

    const usable = mapped.filter(job =>
      validateSample(candidate, job)
    );

    let status =
      "possible-alternative-feed";

    if (!jobs.length) {

      status = "accessible-empty";

    } else if (!usable.length) {

      status = "alternative-url-review";
    }

    return {

      ...base,

      httpStatus: response.status,

      status,

      jobsObserved: jobs.length,

      matchingBoardUrls: usable.length,

      sample: usable.length
        ? usable.slice(0, 3)
        : mapped.slice(0, 3),

      partialFeed:
        candidate.provider === "lever" &&
        jobs.length >= 5
    };

  } catch (error) {

    return {

      ...base,

      status: "request-or-response-error",

      jobsObserved: 0,

      error: error.message
    };
  }
}

async function main() {

  const tasks = targets.flatMap(source =>
    buildAlternatives(source).map(
      candidate => ({
        source,
        candidate
      })
    )
  );

  const totalChecks = tasks.length;

  const output = [];

  console.log(
    "Unavailable employer sources:",
    targets.length
  );

  console.log(
    "Alternative endpoint checks:",
    totalChecks
  );

  console.log(
    "Concurrency:",
    CONCURRENCY
  );

  async function worker() {

    while (tasks.length) {

      const {
        source,
        candidate
      } = tasks.shift();

      const result =
        await probe(source, candidate);

      output.push(result);

      console.log(

        "[" + output.length +
        "/" + totalChecks + "]",

        source.company,

        "|", candidate.provider,

        "|", candidate.region,

        "|", result.status,

        "| Observed:", result.jobsObserved
      );

      await delay(750);
    }
  }

  await Promise.all(
    Array.from(
      { length: CONCURRENCY },
      () => worker()
    )
  );

  assert.equal(
    output.length,
    totalChecks
  );

  const recovered = output.filter(row =>
    row.status ===
      "possible-alternative-feed" ||
    row.status ===
      "alternative-url-review"
  );

  const recoveredCompanies = new Set(
    recovered.map(row => row.company)
  );

  const unresolved = targets.filter(
    row =>
      !recoveredCompanies.has(row.company)
  );

  const distribution = {};

  for (const row of output) {

    distribution[row.status] =
      (distribution[row.status] || 0) + 1;
  }

  assert.ok(
    output.every(row =>
      row.enabled === false &&
      row.ownershipVerified === false
    )
  );

  protectedFiles.forEach((file, index) => {

    assert.equal(
      hash(file),
      originalHashes[index],
      "Protected file unexpectedly changed"
    );
  });

  const summary = {

    unavailableEmployers:
      targets.length,

    alternativeChecks:
      totalChecks,

    networkRequests,

    possibleAlternativeFeeds:
      recovered.length,

    employersWithPossibleAlternatives:
      recoveredCompanies.size,

    unresolvedEmployers:
      unresolved.length,

    observedAlternativeFeedEntries:
      recovered.reduce(
        (sum, row) =>
          sum + row.jobsObserved,
        0
      ),

    ownershipApprovals: 0,

    newlyEnabledSources: 0,

    databaseConnections: 0,

    databaseWrites: 0,

    jobsPublished: 0,

    statusDistribution:
      distribution
  };

  const reportPath = path.join(

    folder,

    "Employer_Board_Recovery-" +

    new Date().toISOString()
      .replace(/[:.]/g, "-") +

    ".json"
  );

  fs.writeFileSync(

    reportPath,

    JSON.stringify(
      {
        summary,
        recovered,
        unresolved,
        allChecks: output
      },
      null,
      2
    ) + "\n",

    {
      encoding: "utf8",
      flag: "wx"
    }
  );

  console.log(
    "\n===== POSSIBLE ALTERNATIVE FEEDS ====="
  );

  console.table(
    recovered.map(row => ({

      company: row.company,

      originalProvider:
        row.originalProvider,

      recoveredProvider:
        row.candidateProvider,

      region: row.region,

      token: row.candidateToken,

      observedJobs: row.jobsObserved,

      status: row.status
    }))
  );

  console.log(
    "\n===== REPRESENTATIVE RECOVERED VACANCIES ====="
  );

  console.log(
    JSON.stringify(
      recovered.map(row => ({
        company: row.company,
        provider: row.candidateProvider,
        region: row.region,
        sample: row.sample
      })),
      null,
      2
    )
  );

  console.log(
    "\n===== UNRESOLVED EMPLOYERS ====="
  );

  console.table(
    unresolved.map(row => ({
      company: row.company,
      originalProvider: row.provider,
      originalToken: row.token
    }))
  );

  console.log(
    "\n===== RECOVERY SUMMARY ====="
  );

  console.log(
    JSON.stringify(summary, null, 2)
  );

  console.log("\nReport:", reportPath);

  console.log(
    "All protected registries unchanged."
  );

  console.log(
    "All discovered alternatives remain disabled."
  );

  console.log(
    "Employer ownership verification pending."
  );
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});