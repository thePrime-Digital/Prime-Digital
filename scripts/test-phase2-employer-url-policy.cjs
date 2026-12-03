"use strict";

const assert = require("node:assert/strict");

const {
  RULES,
  validateEmployerUrl
} = require("../lib/jobs/phase2-employer-url-policy.cjs");

const cases = [

  // Actual URL patterns from the live audit.

  [
    "Coinbase observed URL",
    "coinbase",
    "8175363",
    "https://www.coinbase.com/careers/positions/8175363?gh_jid=8175363",
    true
  ],

  [
    "Databricks observed URL",
    "databricks",
    "8805655002",
    "https://databricks.com/company/careers/open-positions/job?gh_jid=8805655002",
    true
  ],

  [
    "Datadog observed URL",
    "datadog",
    "8257324",
    "https://careers.datadoghq.com/detail/8257324/?gh_jid=8257324",
    true
  ],

  [
    "Lucid Motors observed URL",
    "lucidmotors",
    "5093940007",
    "https://lucidmotors.com/careers/search/5093940007?gh_jid=5093940007",
    true
  ],

  [
    "Stripe observed URL",
    "stripe",
    "8172510",
    "https://stripe.com/jobs/search?gh_jid=8172510",
    true
  ],

  [
    "Tamara EU Greenhouse URL",
    "tamara",
    "4969403101",
    "https://job-boards.eu.greenhouse.io/tamara/jobs/4969403101",
    true
  ],

  // Unsafe or mismatched URL tests.

  [
    "Incorrect employer domain",
    "stripe",
    "123",
    "https://example.com/jobs/search?gh_jid=123",
    false
  ],

  [
    "Lookalike employer domain",
    "stripe",
    "123",
    "https://stripe.com.example.com/jobs/search?gh_jid=123",
    false
  ],

  [
    "Insecure HTTP URL",
    "stripe",
    "123",
    "http://stripe.com/jobs/search?gh_jid=123",
    false
  ],

  [
    "Incorrect query vacancy ID",
    "stripe",
    "123",
    "https://stripe.com/jobs/search?gh_jid=999",
    false
  ],

  [
    "Incorrect vacancy path ID",
    "coinbase",
    "123",
    "https://www.coinbase.com/careers/positions/999?gh_jid=123",
    false
  ],

  [
    "Incorrect career path",
    "stripe",
    "123",
    "https://stripe.com/unrelated?gh_jid=123",
    false
  ],

  [
    "Missing query vacancy ID",
    "databricks",
    "123",
    "https://databricks.com/company/careers/open-positions/job",
    false
  ],

  [
    "Duplicate query vacancy IDs",
    "stripe",
    "123",
    "https://stripe.com/jobs/search?gh_jid=123&gh_jid=999",
    false
  ],

  [
    "External redirect parameter",
    "stripe",
    "123",
    "https://stripe.com/jobs/search?gh_jid=123&redirect=https://example.com",
    false
  ],

  [
    "Wrong EU Greenhouse employer token",
    "tamara",
    "123",
    "https://job-boards.eu.greenhouse.io/other/jobs/123",
    false
  ],

  [
    "URL containing credentials",
    "stripe",
    "123",
    "https://user:password@stripe.com/jobs/search?gh_jid=123",
    false
  ],

  [
    "Unexpected network port",
    "stripe",
    "123",
    "https://stripe.com:8080/jobs/search?gh_jid=123",
    false
  ],

  [
    "Unknown employer token",
    "unknown",
    "123",
    "https://stripe.com/jobs/search?gh_jid=123",
    false
  ],

  [
    "Invalid vacancy identifier",
    "stripe",
    "invalid",
    "https://stripe.com/jobs/search?gh_jid=invalid",
    false
  ],

  [
    "URL fragment",
    "stripe",
    "123",
    "https://stripe.com/jobs/search?gh_jid=123#redirect",
    false
  ],

  [
    "Invalid URL",
    "stripe",
    "123",
    "not-a-url",
    false
  ]
];

let passed = 0;
let failed = 0;

for (const [
  name,
  token,
  id,
  url,
  expected
] of cases) {

  const result = validateEmployerUrl(

    {
      provider: "greenhouse",
      token
    },

    {
      sourceJobId: id,
      officialUrl: url
    }
  );

  try {

    assert.equal(
      result.patternMatched,
      expected
    );

    assert.equal(
      result.ownershipVerified,
      false
    );

    assert.equal(
      result.publicationApproved,
      false
    );

    console.log("PASS:", name);

    passed++;

  } catch (error) {

    console.log(
      "FAIL:",
      name,
      result,
      error.message
    );

    failed++;
  }
}

console.log("\n===== EMPLOYER URL POLICY SUMMARY =====");

console.table({
  employerRules: Object.keys(RULES).length,
  testCases: cases.length,
  passed,
  failed,
  ownershipApprovals: 0,
  publicationApprovals: 0,
  databaseWrites: 0,
  jobsPublished: 0
});

if (failed) {
  process.exitCode = 1;
} else {
  console.log(
    "\nALL EMPLOYER URL POLICY TESTS PASSED"
  );
}