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
  "scripts/discover-global-phase2.mjs",
  "lib/jobs/phase2-employer-url-policy.cjs"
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

const originalHashes =
  protectedFiles.map(hash);

const queue = read(
  path.join(
    folder,
    "Employer_Ownership_Queue.json"
  )
);

const active = [
  ...read(protectedFiles[0]).sources,
  ...read(protectedFiles[1]).sources
];

const prospects =
  read(protectedFiles[2]).sources;

const {
  validateEmployerUrl
} = require(
  "../lib/jobs/phase2-employer-url-policy.cjs"
);

assert.equal(queue.length, 36);
assert.equal(active.length, 139);
assert.equal(prospects.length, 67);

assert.ok(
  prospects.every(
    source => source.enabled === false
  )
);

function identity(source) {
  return (
    source.provider.toLowerCase() +
    ":" +
    source.token.toLowerCase()
  );
}

const activeKeys = new Set(
  active.map(identity)
);

const prospectKeys = new Set(
  prospects.map(identity)
);

// Career-page starting points.
// Unconfirmed paths are research hypotheses.
// HTTP accessibility alone does not prove ownership.

const careerPages = {

  "Jensen Hughes": [
    "https://www.jensenhughes.com/asia/careers/listing",
    "https://www.jensenhughes.com/careers"
  ],

  "Aleph": [
    "https://www.alephholding.com/careers/"
  ],

  "Ajax Systems": [
    "https://ajax.systems/career/"
  ],

  "Rocket Lab": [
    "https://www.rocketlabusa.com/careers/",
    "https://www.rocketlabcorp.com/careers/"
  ],

  "Airwallex": [
    "https://careers.airwallex.com/jobs/",
    "https://www.airwallex.com/careers.html"
  ],

  "Lucid Motors": [
    "https://lucidmotors.com/careers",
    "https://lucidmotors.com/careers/search"
  ],

  "Halter": [
    "https://www.halterhq.com/careers",
    "https://www.halterhq.com/"
  ],

  "Xero": [
    "https://www.xero.com/careers/"
  ],

  "ShopBack": [
    "https://corporate.shopback.com/careers"
  ],

  "Tamara": [
    "https://tamara.co/en/careers"
  ],

  "Nium": [
    "https://www.nium.com/careers"
  ],

  "Nozomi Networks": [
    "https://www.nozominetworks.com/careers"
  ],

  "Tracksuit": [
    "https://www.gotracksuit.com/careers"
  ],

  "Coda Payments": [
    "https://www.coda.co/careers",
    "https://www.codapayments.com/careers"
  ],

  "Luno": [
    "https://www.luno.com/en/careers"
  ],

  "Databricks": [
    "https://www.databricks.com/company/careers",
    "https://www.databricks.com/company/careers/open-positions"
  ],

  "Stripe": [
    "https://stripe.com/jobs",
    "https://stripe.com/jobs/search"
  ],

  "Anthropic": [
    "https://www.anthropic.com/careers/jobs",
    "https://www.anthropic.com/careers"
  ],

  "Cloudflare": [
    "https://www.cloudflare.com/careers/jobs/",
    "https://www.cloudflare.com/careers/"
  ],

  "Datadog": [
    "https://careers.datadoghq.com/"
  ],

  "Coinbase": [
    "https://www.coinbase.com/careers"
  ],

  "Adyen": [
    "https://careers.adyen.com/vacancies"
  ],

  "Ramp": [
    "https://ramp.com/careers"
  ],

  "Notion": [
    "https://www.notion.com/careers"
  ],

  "Scale AI": [
    "https://scale.com/careers"
  ],

  "Figma": [
    "https://www.figma.com/careers/"
  ],

  "Alan": [
    "https://alan.com/en/careers"
  ],

  "Intercom": [
    "https://www.intercom.com/careers"
  ],

  "Woven by Toyota": [
    "https://woven.toyota/en/careers/"
  ],

  "PayPay": [
    "https://www.paypay.ne.jp/recruit/en/"
  ],

  "Vercel": [
    "https://vercel.com/careers"
  ],

  "Mollie": [
    "https://www.mollie.com/careers"
  ],

  "Back Market": [
    "https://www.backmarket.com/en-us/careers",
    "https://www.backmarket.com/"
  ],

  "Culture Amp": [
    "https://www.cultureamp.com/careers"
  ],

  "Dataiku": [
    "https://www.dataiku.com/careers/"
  ],

  "Miro": [
    "https://miro.com/careers/"
  ]
};

const providerHosts = {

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

const delay = ms =>
  new Promise(resolve =>
    setTimeout(resolve, ms)
  );

const CONCURRENCY = 3;

let requests = 0;

function safeUrl(raw) {

  try {

    const url = new URL(raw);

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port
    ) {
      return null;
    }

    return url;

  } catch {
    return null;
  }
}

function matchingBoard(source, raw) {

  const url = safeUrl(raw);

  if (!url) {
    return false;
  }

  const segment =
    url.pathname.split("/")
      .filter(Boolean)[0];

  return (

    (providerHosts[source.provider] || [])
      .includes(url.hostname) &&

    String(segment ?? "").toLowerCase() ===
      source.token.toLowerCase()
  );
}

function decodeHtml(text) {

  return String(text)
    .replace(/&amp;/gi, "&")
    .replace(/&#38;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\\u0026/gi, "&")
    .replace(/\\u002F/gi, "/")
    .replace(/\\\//g, "/");
}

function extractLinks(html, base) {

  const links = new Set();

  const decoded = decodeHtml(html);

  // Only inspect explicit HTML link attributes.

  const regex =
    /\b(?:href|src|action)\s*=\s*["']([^"']+)["']/gi;

  for (const match of decoded.matchAll(regex)) {

    try {

      const resolved =
        new URL(match[1], base);

      if (safeUrl(resolved.href)) {
        links.add(resolved.href);
      }

    } catch {
      // Invalid links are ignored.
    }
  }

  return [...links];
}

async function fetchPage(raw, source, allowedHosts) {

  let current = raw;

  const redirects = [];

  for (let step = 0; step < 5; step++) {

    const url = safeUrl(current);

    if (!url) {
      return {
        ok: false,
        reason: "unsafe-url"
      };
    }

    // A direct redirect to the matching ATS board
    // is recorded without following arbitrary URLs.

    if (matchingBoard(source, current)) {

      return {
        ok: true,
        directBoardRedirect: current,
        redirects,
        links: []
      };
    }

    if (!allowedHosts.has(url.hostname)) {

      return {
        ok: false,
        reason: "unconfirmed-redirect-domain",
        redirects
      };
    }

    requests++;

    const response = await fetch(current, {

      method: "GET",

      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent":
          "PDS-JobConnect-OwnershipAudit/2.0"
      },

      redirect: "manual",

      signal:
        AbortSignal.timeout(15000)
    });

    if (
      response.status >= 300 &&
      response.status < 400
    ) {

      const location =
        response.headers.get("location");

      if (response.body) {
        await response.body.cancel();
      }

      if (!location) {
        return {
          ok: false,
          reason: "missing-redirect-location"
        };
      }

      const next =
        new URL(location, current).href;

      redirects.push({
        from: current,
        to: next
      });

      current = next;

      continue;
    }

    if (!response.ok) {

      if (response.body) {
        await response.body.cancel();
      }

      return {
        ok: false,
        reason: "HTTP " + response.status,
        redirects
      };
    }

    const type =
      response.headers.get("content-type") || "";

    if (!type.includes("html")) {

      if (response.body) {
        await response.body.cancel();
      }

      return {
        ok: false,
        reason: "unexpected-content-type"
      };
    }

    // Limit downloaded HTML to 4 MB.

    const reader = response.body.getReader();

    const chunks = [];
    let bytes = 0;

    try {

      while (true) {

        const result = await reader.read();

        if (result.done) {
          break;
        }

        bytes += result.value.byteLength;

        if (bytes > 4 * 1024 * 1024) {

          await reader.cancel();

          return {
            ok: false,
            reason: "page-size-limit"
          };
        }

        chunks.push(Buffer.from(result.value));
      }

    } finally {

      reader.releaseLock();
    }

    const html =
      Buffer.concat(chunks).toString("utf8");

    return {

      ok: true,

      finalUrl: current,

      redirects,

      contentHash:
        crypto.createHash("sha256")
          .update(html)
          .digest("hex"),

      links:
        extractLinks(html, current)
    };
  }

  return {
    ok: false,
    reason: "redirect-limit"
  };
}

function matchingBrandedJob(source, link) {

  if (
    source.category !==
      "branded-or-regional-url-review"
  ) {
    return false;
  }

  const url = safeUrl(link);

  if (!url) {
    return false;
  }

  const id =
    url.searchParams.get("gh_jid") ||
    url.pathname.split("/")
      .filter(Boolean).pop();

  if (!/^[0-9]+$/.test(id || "")) {
    return false;
  }

  const result = validateEmployerUrl(

    {
      provider: source.provider,
      token: source.token
    },

    {
      sourceJobId: id,
      officialUrl: link
    }
  );

  return result.patternMatched === true
    ? id
    : false;
}

// Independently compare branded career links
// against job IDs present in the current ATS feed.

async function checkBrandedFeed(source, ids) {

  if (!ids.length) {
    return [];
  }

  requests++;

  const endpoint =
    "https://boards-api.greenhouse.io/v1/boards/" +
    encodeURIComponent(source.token) +
    "/jobs";

  const response = await fetch(endpoint, {

    method: "GET",

    headers: {
      Accept: "application/json",
      "User-Agent":
        "PDS-JobConnect-OwnershipAudit/2.0"
    },

    redirect: "error",

    signal:
      AbortSignal.timeout(20000)
  });

  if (!response.ok) {

    if (response.body) {
      await response.body.cancel();
    }

    return [];
  }

  const data = await response.json();

  if (!Array.isArray(data.jobs)) {
    return [];
  }

  const wanted = new Set(ids);

  return data.jobs.filter(job => {

    const id = String(job.id);

    if (!wanted.has(id)) {
      return false;
    }

    return validateEmployerUrl(

      {
        provider: source.provider,
        token: source.token
      },

      {
        sourceJobId: id,
        officialUrl: job.absolute_url
      }

    ).patternMatched === true;

  }).map(job => ({
    id: String(job.id),
    title: job.title,
    officialUrl: job.absolute_url
  }));
}

async function verify(source) {

  assert.ok(
    prospectKeys.has(identity(source))
  );

  assert.ok(
    !activeKeys.has(identity(source))
  );

  const seeds = [

    ...new Set([

      ...(careerPages[source.company] || []),

      source.employerCareerWebsite

    ].filter(Boolean))
  ];

  const allowedHosts = new Set();

  for (const seed of seeds) {

    const url = safeUrl(seed);

    if (url) {

      allowedHosts.add(url.hostname);

      if (url.hostname.startsWith("www.")) {

        allowedHosts.add(
          url.hostname.slice(4)
        );

      } else {

        allowedHosts.add(
          "www." + url.hostname
        );
      }
    }
  }

  const evidence = [];
  const attempts = [];

  for (const seed of seeds) {

    try {

      const result =
        await fetchPage(
          seed,
          source,
          allowedHosts
        );

      attempts.push({

        page: seed,

        accessible: result.ok,

        reason:
          result.reason ?? null,

        finalUrl:
          result.finalUrl ?? null,

        contentHash:
          result.contentHash ?? null,

        redirects:
          result.redirects ?? []
      });

      if (result.directBoardRedirect) {

        evidence.push({

          type:
            "official-page-to-ats-redirect",

          page: seed,

          board:
            result.directBoardRedirect
        });

        break;
      }

      if (!result.ok) {
        continue;
      }

      const matchingLinks =
        result.links.filter(link =>
          matchingBoard(source, link)
        );

      if (matchingLinks.length) {

        evidence.push({

          type:
            "official-page-matching-ats-link",

          page:
            result.finalUrl,

          links:
            matchingLinks.slice(0, 10),

          contentHash:
            result.contentHash
        });

        break;
      }

      const brandedIds = [

        ...new Set(

          result.links.map(link =>
            matchingBrandedJob(source, link)
          ).filter(Boolean)
        )
      ];

      if (brandedIds.length) {

        const matches =
          await checkBrandedFeed(
            source,
            brandedIds
          );

        if (matches.length) {

          evidence.push({

            type:
              "career-page-and-feed-job-id-match",

            page:
              result.finalUrl,

            matchingJobs:
              matches.slice(0, 10),

            matchingJobCount:
              matches.length,

            contentHash:
              result.contentHash
          });

          break;
        }
      }

    } catch (error) {

      attempts.push({

        page: seed,

        accessible: false,

        reason:
          error.message
      });
    }

    await delay(500);
  }

  const corroborated =
    evidence.length > 0;

  return {

    ...source,

    ownershipEvidence:
      evidence,

    checkedPages:
      attempts,

    ownershipEvidenceCorroborated:
      corroborated,

    verificationStatus:
      corroborated

        ? "career-page-feed-link-observed"

        : "ownership-evidence-incomplete",

    discoveryEligible:
      corroborated,

    ownershipVerified:
      false,

    enabled:
      false,

    productionApproved:
      false,

    approvalStatus:
      "pending-manual-approval",

    checkedAt:
      new Date().toISOString()
  };
}

async function main() {

  const pending = [...queue];
  const results = [];

  console.log(
    "Employers to investigate:", queue.length
  );

  console.log(
    "Production activation: DISABLED"
  );

  console.log(
    "Database connection: NONE"
  );

  async function worker() {

    while (pending.length) {

      const source = pending.shift();

      const result = await verify(source);

      results.push(result);

      console.log(

        "[" + results.length +
        "/" + queue.length + "]",

        source.company,

        "|",

        result.discoveryEligible

          ? "EVIDENCE FOUND"

          : "DEFERRED",

        "| Observed entries:",

        source.observedJobs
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
    results.length,
    queue.length
  );

  const corroborated =
    results.filter(
      row => row.discoveryEligible
    );

  const deferred =
    results.filter(
      row => !row.discoveryEligible
    );

  // This registry is for read-only discovery.
  // It is NOT an active production registry.

  const discoveryRegistry = {

    version: 1,

    phase:
      "GLOBAL_PHASE2",

    mode:
      "DISCOVERY_ONLY",

    createdAt:
      new Date().toISOString(),

    productionActivation:
      false,

    sources:
      corroborated.map(source => ({

        company:
          source.company,

        provider:
          source.provider,

        token:
          source.token,

        careerBoard:
          source.careerBoard,

        targetCountries:
          source.targetCountries,

        observedJobs:
          source.observedJobs,

        urlPolicy:

          source.category ===
            "branded-or-regional-url-review"

            ? "employer-specific"

            : "standard-ats",

        ownershipEvidence:
          source.ownershipEvidence,

        ownershipEvidenceCorroborated:
          true,

        discoveryEligible:
          true,

        ownershipVerified:
          false,

        productionApproved:
          false,

        enabled:
          false,

        approvalStatus:
          "pending-manual-approval"
      }))
  };

  assert.equal(

    new Set(

      discoveryRegistry.sources.map(
        identity
      )

    ).size,

    discoveryRegistry.sources.length
  );

  assert.ok(

    discoveryRegistry.sources.every(
      source =>

        source.enabled === false &&

        source.productionApproved === false &&

        !activeKeys.has(identity(source))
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

  const sumJobs = rows =>
    rows.reduce(
      (sum, row) =>
        sum + row.observedJobs,
      0
    );

  const summary = {

    activeSources:
      active.length,

    prospectiveSources:
      prospects.length,

    ownershipSourcesChecked:
      results.length,

    corroboratedDiscoverySources:
      corroborated.length,

    ownershipEvidenceIncomplete:
      deferred.length,

    previouslyDeferredSources:
      31,

    totalDeferredSources:
      31 + deferred.length,

    observedEntriesInCorroboratedFeeds:
      sumJobs(corroborated),

    observedEntriesInDeferredFeeds:
      sumJobs(deferred),

    formalOwnershipApprovals:
      0,

    newlyEnabledProductionSources:
      0,

    duplicateIdentities:
      0,

    networkRequests:
      requests,

    databaseConnections:
      0,

    databaseWrites:
      0,

    jobsPublished:
      0
  };

  const output = path.join(

    "global-job-audit",

    "phase2-discovery-approval-" +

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
    "Employer_Ownership_All_Results.json",
    results
  );

  save(
    "Employer_Corroborated_Sources.json",
    corroborated
  );

  save(
    "Employer_Ownership_Deferred.json",
    deferred
  );

  save(
    "Phase2_Discovery_Only_Registry.json",
    discoveryRegistry
  );

  save(
    "Milestone_8_Summary.json",
    summary
  );

  console.log(
    "\n===== CORROBORATED DISCOVERY SOURCES ====="
  );

  console.table(
    corroborated.map(source => ({

      company:
        source.company,

      provider:
        source.provider,

      token:
        source.token,

      observedJobs:
        source.observedJobs,

      evidence:
        source.ownershipEvidence[0]?.type,

      enabled:
        source.enabled
    }))
  );

  console.log(
    "\n===== DEFERRED OWNERSHIP SOURCES ====="
  );

  console.table(
    deferred.map(source => ({

      company:
        source.company,

      provider:
        source.provider,

      observedJobs:
        source.observedJobs,

      reason:
        "Insufficient ownership evidence"
    }))
  );

  console.log(
    "\n===== MILESTONE 8 SUMMARY ====="
  );

  console.log(
    JSON.stringify(summary, null, 2)
  );

  console.log("\nReports:", output);

  console.log(
    "All protected files unchanged."
  );

  console.log(
    "Production activation: ZERO"
  );

  console.log(
    "Database writes: ZERO"
  );

  console.log(
    "Jobs published: ZERO"
  );

  if (!corroborated.length) {

    console.log(
      "WARNING: No corroborated sources available."
    );

    process.exitCode = 2;

  } else {

    console.log(
      "\nMILESTONE 8 DISCOVERY REGISTRY PREPARED"
    );
  }
}

main().catch(error => {

  console.error(error);

  process.exitCode = 1;
});