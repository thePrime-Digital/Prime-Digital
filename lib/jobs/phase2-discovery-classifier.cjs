"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const root = path.resolve(__dirname, "../..");

function loadTS(relativePath, dependencies = {}) {
  const source = fs.readFileSync(
    path.join(root, relativePath),
    "utf8"
  );

  const result = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    reportDiagnostics: true,
  });

  const errors = (result.diagnostics || []).filter(
    (item) => item.category === ts.DiagnosticCategory.Error
  );

  if (errors.length) {
    throw new Error("TypeScript transpilation failed");
  }

  const module = { exports: {} };

  const factory = vm.runInNewContext(
    "(function(require,module,exports){" +
      result.outputText +
      "\n})",
    {},
    { timeout: 5000 }
  );

  factory(
    (name) => {
      if (Object.prototype.hasOwnProperty.call(
        dependencies,
        name
      )) {
        return dependencies[name];
      }

      throw new Error("Unexpected dependency: " + name);
    },
    module,
    module.exports
  );

  return module.exports;
}

const countries = loadTS(
  "lib/jobs/global-countries.ts"
);

const classifier = loadTS(
  "lib/jobs/international-location.ts",
  { "./global-countries": countries }
);

function classifyDiscoveryCandidate(job) {
  if (!job || typeof job !== "object" || Array.isArray(job)) {
    throw new TypeError("Expected a job object");
  }

  const location =
    typeof job.location === "string"
      ? job.location
      : typeof job.locationLabel === "string"
        ? job.locationLabel
        : "";

  const result =
    classifier.classifyInternationalLocation(location);

  const sourceCountry =
    typeof job.countryCode === "string"
      ? job.countryCode.trim().toUpperCase()
      : "";

  const countryConflict =
    Boolean(sourceCountry) &&
    sourceCountry !== result.countryCode;

  // Preserve the original job without trusting
  // its potentially unverified location fields.
  const candidate = {
    ...job,
    countryCode: countryConflict
      ? null
      : result.countryCode,
    country: countryConflict
      ? null
      : result.country,
    locationLabel: result.locationLabel,
    locationReviewStatus: countryConflict
      ? "needs-review"
      : result.locationReviewStatus,
    classification: countryConflict
      ? "source-country-conflict-review"
      : result.classification,
    publicationStatus: "not-published",
  };

  return {
    candidate,
    eligibleForFurtherVerification:
      candidate.locationReviewStatus === "verified",
  };
}

function classifyDiscoveryBatch(jobs) {
  if (!Array.isArray(jobs)) {
    throw new TypeError("Expected an array of jobs");
  }

  const candidates = [];
  const manualReview = [];

  for (const job of jobs) {
    const result = classifyDiscoveryCandidate(job);

    if (result.eligibleForFurtherVerification) {
      candidates.push(result.candidate);
    } else {
      manualReview.push(result.candidate);
    }
  }

  return {
    candidates,
    manualReview,
    summary: {
      input: jobs.length,
      candidates: candidates.length,
      manualReview: manualReview.length,
      databaseWrites: 0,
      jobsPublished: 0,
    },
  };
}

module.exports = {
  classifyDiscoveryCandidate,
  classifyDiscoveryBatch,
};
