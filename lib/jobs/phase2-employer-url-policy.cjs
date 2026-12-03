"use strict";

// Observed URL patterns only.
// These rules do not establish employer ownership.

const RULES = Object.freeze({

  coinbase: Object.freeze({
    host: "www.coinbase.com",
    prefix: "/careers/positions/",
    pathContainsId: true,
    queryContainsId: true
  }),

  databricks: Object.freeze({
    host: "databricks.com",
    path: "/company/careers/open-positions/job",
    queryContainsId: true
  }),

  datadog: Object.freeze({
    host: "careers.datadoghq.com",
    prefix: "/detail/",
    pathContainsId: true,
    queryContainsId: true
  }),

  lucidmotors: Object.freeze({
    host: "lucidmotors.com",
    prefix: "/careers/search/",
    pathContainsId: true,
    queryContainsId: true
  }),

  stripe: Object.freeze({
    host: "stripe.com",
    path: "/jobs/search",
    queryContainsId: true
  }),

  tamara: Object.freeze({
    host: "job-boards.eu.greenhouse.io",
    prefix: "/tamara/jobs/",
    pathContainsId: true,
    queryContainsId: false
  })
});

function validateEmployerUrl(source, job) {

  const reject = reason => ({
    patternMatched: false,
    reason,
    ownershipVerified: false,
    publicationApproved: false
  });

  if (!source || !job) {
    return reject("missing-input");
  }

  const provider = String(
    source.provider ?? ""
  ).toLowerCase();

  const token = String(
    source.token ?? ""
  ).toLowerCase();

  if (provider !== "greenhouse") {
    return reject("unsupported-provider");
  }

  if (!Object.hasOwn(RULES, token)) {
    return reject("unrecognised-employer");
  }

  const rule = RULES[token];

  const id = String(
    job.sourceJobId ?? job.id ?? ""
  ).trim();

  if (!/^[0-9]+$/.test(id)) {
    return reject("invalid-job-id");
  }

  let url;

  try {

    url = new URL(
      job.officialUrl ?? job.url ?? ""
    );

  } catch {

    return reject("invalid-url");
  }

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash
  ) {
    return reject("unsafe-url");
  }

  if (url.hostname !== rule.host) {
    return reject("employer-host-mismatch");
  }

  const normalizedPath =
    url.pathname.replace(/\/$/, "");

  if (rule.pathContainsId) {

    const expectedPath =
      rule.prefix + id;

    if (normalizedPath !== expectedPath) {
      return reject("job-path-mismatch");
    }

  } else if (
    normalizedPath !== rule.path
  ) {

    return reject("career-path-mismatch");
  }

  if (rule.queryContainsId) {

    const values =
      url.searchParams.getAll("gh_jid");

    if (
      values.length !== 1 ||
      values[0] !== id
    ) {
      return reject("query-job-id-mismatch");
    }

    for (const key of url.searchParams.keys()) {

      if (key !== "gh_jid") {
        return reject("unexpected-query-parameter");
      }
    }

  } else if (url.search) {

    return reject("unexpected-query-parameter");
  }

  return {
    patternMatched: true,

    reason:
      "observed-employer-url-pattern-matched",

    employerToken: token,

    hostname: url.hostname,

    canonicalUrl: url.href,

    ownershipVerified: false,

    publicationApproved: false
  };
}

module.exports = {
  RULES,
  validateEmployerUrl
};