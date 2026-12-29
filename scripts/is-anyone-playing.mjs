#!/usr/bin/env node
// Is anyone playing? Counts play events across the whole prod environment.
//
// Usage:  with-be scripts/is-anyone-playing.mjs [--minutes 60]
//
// Exit 0: nobody is playing, clear to deploy.  Exit 1: someone is playing.  Exit 2: trouble.
//
// Same query as the "Who is playing?" panel on the board "Is Someone Playing Right Now?".
// Needs HONEYCOMB_MARKER_KEY (prod key with Queries access); HONEYCOMB_API_KEY is the
// `local` ingest key and can't query.

const EXPECTED_ENV = "mtg-deck-shuffler";
const API = process.env.HONEYCOMB_API_ENDPOINT || "https://api.honeycomb.io";
const BOARD_URL = `https://ui.honeycomb.io/modernity/environments/${EXPECTED_ENV}/board/iFWhpa9AFeC`;

const PLAY_SPAN_NAMES = [
  "shape.moved",
  "card.zoneMoved",
  "sse subscription: card.played",
  "add player furniture",
  "shared tabletop action",
];

function minutesArg() {
  const i = process.argv.indexOf("--minutes");
  if (i === -1) return 60;
  const n = Number(process.argv[i + 1]);
  if (!Number.isInteger(n) || n <= 0) fail("--minutes needs a positive integer");
  return n;
}

function fail(message) {
  console.error(`is-anyone-playing: ${message}`);
  process.exit(2);
}

async function honeycomb(key, path, body) {
  const response = await fetch(`${API}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "X-Honeycomb-Team": key, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) fail(`${path} → ${response.status} ${await response.text()}`);
  return response.json();
}

async function main() {
  const key = process.env.HONEYCOMB_MARKER_KEY;
  if (!key) fail("HONEYCOMB_MARKER_KEY not set; run with `with-be`");

  const auth = await honeycomb(key, "/1/auth");
  if (auth.environment?.slug !== EXPECTED_ENV) {
    fail(`key is for environment '${auth.environment?.slug}', expected '${EXPECTED_ENV}'`);
  }

  const minutes = minutesArg();
  const query = await honeycomb(key, "/1/queries/__all__", {
    time_range: minutes * 60,
    calculations: [{ op: "COUNT" }],
    breakdowns: ["service.name", "table.name"],
    filter_combination: "OR",
    filters: [
      { column: "http.route", op: "contains", value: ":gameId" },
      { column: "name", op: "in", value: PLAY_SPAN_NAMES },
    ],
  });
  const run = await honeycomb(key, "/1/query_results/__all__", {
    query_id: query.id,
    disable_series: true,
  });

  let result = run;
  for (let attempt = 0; !result.complete && attempt < 20; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    result = await honeycomb(key, `/1/query_results/__all__/${run.id}`);
  }
  if (!result.complete) fail("query did not finish");

  const rows = (result.data?.results ?? []).map((r) => r.data).filter((d) => d.COUNT > 0);
  if (rows.length === 0) {
    console.log(`Nobody is playing: no play events in the last ${minutes} min. Clear to deploy.`);
    process.exit(0);
  }

  console.log(`Someone is playing! Play events in the last ${minutes} min:`);
  for (const row of rows) {
    console.log(`  ${row["service.name"]}  table=${row["table.name"] ?? "-"}  events=${row.COUNT}`);
  }
  console.log(`  ${result.links?.query_url ?? BOARD_URL}`);
  process.exit(1);
}

main().catch((error) => fail(error.message));
