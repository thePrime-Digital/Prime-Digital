/**
 * Prime Digital School - Global Job Connect
 *
 * Conservative international location classification.
 *
 * This module does not publish jobs or write to MongoDB.
 * Only an explicit, unambiguous supported country can
 * receive a verified country classification.
 */

import {
  ALL_JOB_COUNTRIES,
} from "./global-countries";

export type InternationalLocationResult = {
  countryCode: string | null;
  country: string | null;
  classification:
    | "explicit-country"
    | "country-restricted-remote"
    | "multi-country-review"
    | "unsupported-country-review"
    | "worldwide-remote-review"
    | "ambiguous-location-review";
  locationReviewStatus: "verified" | "needs-review";
  locationLabel: string;
  workMode: "remote" | "unknown";
};

const COUNTRY_ALIASES: Record<string, string[]> = {
  US: [
    "United States",
    "United States of America",
    "USA",
    "U.S.A.",
    "U.S.",
  ],
  AE: ["United Arab Emirates", "UAE"],
  GB: ["United Kingdom", "UK", "Great Britain"],
  SA: ["Saudi Arabia", "KSA"],
  NZ: ["New Zealand"],
};

const UNSUPPORTED_COUNTRIES = [
  "Philippines",
  "Portugal",
  "Belgium",
  "Austria",
  "Greece",
  "Czech Republic",
  "Czechia",
  "Romania",
  "Hungary",
  "Ukraine",
  "Russia",
  "Vietnam",
  "Taiwan",
  "Hong Kong",
  "Bangladesh",
  "Pakistan",
  "Sri Lanka",
  "Nepal",
  "Egypt",
  "Kenya",
  "Nigeria",
  "Argentina",
  "Chile",
  "Colombia",
  "Peru",
  "China",
  "Brazil",
  "Mexico",
  "Spain",
  "Italy",
  "Switzerland",
  "Poland",
  "Sweden",
  "Norway",
  "Denmark",
  "Finland",
  "Turkey",
  "Jordan",
  "Kuwait",
  "Oman",
  "Bahrain",
  "Indonesia",
  "Thailand",
  "South Korea",
  "South Africa",
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsPhrase(
  input: string,
  phrase: string,
): boolean {
  const pattern = new RegExp(
    `(?:^|[^a-zA-Z])${escapeRegex(phrase)}(?=$|[^a-zA-Z])`,
    "i",
  );

  return pattern.test(input);
}

function explicitCountryCodes(
  input: string,
): string[] {
    input = input.replace(
    /\bnorthern\s+ireland\b/gi,
    "United Kingdom"
  );

  const matches = new Set<string>();

  for (const country of ALL_JOB_COUNTRIES) {
    const aliases = [
      country.name,
      ...(COUNTRY_ALIASES[country.code] ?? []),
    ];

    if (aliases.some((alias) => containsPhrase(input, alias))) {
      matches.add(country.code);
    }
  }

  return [...matches];
}

function review(
  locationLabel: string,
  classification: InternationalLocationResult["classification"],
  workMode: "remote" | "unknown",
): InternationalLocationResult {
  return {
    countryCode: null,
    country: null,
    classification,
    locationReviewStatus: "needs-review",
    locationLabel,
    workMode,
  };
}

export function classifyInternationalLocation(
  rawLocation: string,
): InternationalLocationResult {
  const locationLabel =
    String(rawLocation ?? "").trim();

  const remote =
    /\b(remote|work from anywhere|work from home|wfh)\b/i
      .test(locationLabel);

  const workMode = remote ? "remote" : "unknown";

  if (!locationLabel) {
    return review(
      "Location not specified",
      "ambiguous-location-review",
      workMode,
    );
  }

  if (
    /\b(worldwide|global|anywhere|emea|apac|latam)\b/i
      .test(locationLabel)
  ) {
    return review(
      locationLabel,
      "worldwide-remote-review",
      workMode,
    );
  }

  const complexLocation =
    /\b(?:and|or|except|excluding|exclude|outside|across|other than|not based in)\b|[\/&]/i
      .test(locationLabel);

  if (complexLocation) {
    return review(
      locationLabel,
      "ambiguous-location-review",
      workMode,
    );
  }

  const codes = explicitCountryCodes(locationLabel);

  if (codes.length > 1) {
    return review(
      locationLabel,
      "multi-country-review",
      workMode,
    );
  }

  const unsupported = UNSUPPORTED_COUNTRIES.some(
    (name) => containsPhrase(locationLabel, name),
  );

  if (unsupported) {
    return review(
      locationLabel,
      "unsupported-country-review",
      workMode,
    );
  }

  // A semicolon or vertical bar can separate locations.
  // Every segment must independently identify the same
  // country; otherwise the record requires manual review.
  const segments = locationLabel
    .split(/\s*[;|]\s*/)
    .map((value) => value.trim())
    .filter(Boolean);

  if (segments.length > 1) {
    const segmentCodes = segments.map(
      (segment) => explicitCountryCodes(segment),
    );

    const consistentlyClassified =
      codes.length === 1 &&
      segmentCodes.every(
        (items) =>
          items.length === 1 && items[0] === codes[0],
      );

    if (!consistentlyClassified) {
      return review(
        locationLabel,
        "multi-country-review",
        workMode,
      );
    }
  }

  if (codes.length !== 1) {
    return review(
      locationLabel,
      "ambiguous-location-review",
      workMode,
    );
  }

  const country = ALL_JOB_COUNTRIES.find(
    (item) => item.code === codes[0],
  );

  if (!country || !country.enabled) {
    return review(
      locationLabel,
      "unsupported-country-review",
      workMode,
    );
  }

  return {
    countryCode: country.code,
    country: country.name,
    classification: remote
      ? "country-restricted-remote"
      : "explicit-country",
    locationReviewStatus: "verified",
    locationLabel,
    workMode,
  };
}
