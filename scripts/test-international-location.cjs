const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const assert = require("node:assert/strict");

const root = process.cwd();

function loadTS(file, dependencies = {}) {
  const source = fs.readFileSync(
    path.join(root, file),
    "utf8",
  );

  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;

  const module = { exports: {} };

  vm.runInNewContext(
    "(function(require,module,exports){" +
      output +
      "\n})",
    {},
  )(
    (name) => {
      if (dependencies[name]) {
        return dependencies[name];
      }
      throw new Error("Unexpected import: " + name);
    },
    module,
    module.exports,
  );

  return module.exports;
}

const countries = loadTS(
  "lib/jobs/global-countries.ts",
);

const locationModule = loadTS(
  "lib/jobs/international-location.ts",
  {
    "./global-countries": countries,
  },
);

const classify =
  locationModule.classifyInternationalLocation;

const cases = [
  ["New York, United States", "US", "verified"],
  ["Paris, France", "FR", "verified"],
  ["Dubai, UAE", "AE", "verified"],
  ["Tokyo, Japan", "JP", "verified"],
  ["Dublin, Ireland", "IE", "verified"],
  ["Amsterdam, Netherlands", "NL", "verified"],
  ["Riyadh, Saudi Arabia", "SA", "verified"],
  ["Doha, Qatar", "QA", "verified"],
  ["Kuala Lumpur, Malaysia", "MY", "verified"],
  ["Auckland, New Zealand", "NZ", "verified"],
  ["Remote - United States", "US", "verified"],
  ["India and Philippines (Remote)", null, "needs-review"],
  ["San Francisco; London, UK", null, "needs-review"],
  ["Remote - Global", null, "needs-review"],
  ["London", null, "needs-review"],
  ["EMEA", null, "needs-review"],
  ["", null, "needs-review"],
  ["Paris, France; Lyon, France", "FR", "verified"],
  ["London, UK; Paris, France", null, "needs-review"],
  ["Remote - Worldwide", null, "needs-review"],
  ["United States; Unknown location", null, "needs-review"],
  ["Singapore", "SG", "verified"],
  ["India", "IN", "verified"],
  ["Germany", "DE", "verified"],
  ["Canada", "CA", "verified"],
  ["Australia", "AU", "verified"],
];

let passed = 0;

for (const [input, expectedCode, expectedStatus] of cases) {
  const result = classify(input);

  assert.equal(
    result.countryCode,
    expectedCode,
    "Country mismatch: " + input,
  );

  assert.equal(
    result.locationReviewStatus,
    expectedStatus,
    "Review status mismatch: " + input,
  );

  console.log(
    "PASS:",
    input || "(empty location)",
    "=>",
    result.countryCode ?? "REVIEW",
  );

  passed++;
}

assert.equal(countries.ALL_JOB_COUNTRIES.length, 16);

console.log("\nALL TESTS PASSED:", passed);
console.log("COUNTRIES VERIFIED: 16");
console.log("DATABASE WRITES: 0");
