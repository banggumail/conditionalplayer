import { test } from "node:test";
import assert from "node:assert/strict";
import { baseTime, parseObservation, isPlaybackAllowed, fetchSeoulWeather, MAX_AGE_MS } from "../lib/seoul-weather.ts";

const now = Date.parse("2026-11-26T12:20:00+09:00");
function observation(pty = "3", date = "20261126", time = "1200") {
  return { response: { header: { resultCode: "00" }, body: { items: { item: [
    { category: "PTY", obsrValue: pty, baseDate: date, baseTime: time, nx: 59, ny: 126 },
    { category: "T1H", obsrValue: "-2.5", baseDate: date, baseTime: time, nx: 59, ny: 126 },
  ] } } } };
}

test("Korean midnight and previous-hour requests use the correct calendar day", () => {
  const midnight = Date.parse("2026-01-01T00:05:00+09:00");
  assert.deepEqual(baseTime(midnight), { date: "20260101", time: "0000" });
  assert.deepEqual(baseTime(midnight, 1), { date: "20251231", time: "2300" });
});

test("snow and snow flurries allow playback; rain and mixed precipitation do not", () => {
  for (const pty of ["0", "1", "2", "3", "5", "6", "7"]) {
    const state = parseObservation(observation(pty), now);
    assert.equal(isPlaybackAllowed(state, now), pty === "3" || pty === "7");
  }
});

test("old, future, malformed, and other-location observations fail closed", () => {
  assert.throws(() => parseObservation(observation("3", "20261126", "1000"), now));
  assert.throws(() => parseObservation(observation("3", "20261126", "1300"), now));
  assert.throws(() => parseObservation(observation(""), now));
  assert.throws(() => parseObservation(observation("999"), now));
  assert.throws(() => parseObservation(null, now));
  const otherLocation = observation();
  otherLocation.response.body.items.item[0].nx = 61;
  assert.throws(() => parseObservation(otherLocation, now));
});

test("a previously valid snow result expires even without another response", () => {
  const state = parseObservation(observation(), now);
  const deadline = Date.parse(state.observedAt) + MAX_AGE_MS;
  assert.equal(isPlaybackAllowed(state, deadline - 1), true);
  assert.equal(isPlaybackAllowed(state, deadline), false);
  assert.equal(isPlaybackAllowed({ ...state, expiresAt: "2099-01-01" }, now), false);
  assert.equal(isPlaybackAllowed({}, now), false);
});

test("latest-hour data not yet available retries the previous hour", async () => {
  const requests: URL[] = [];
  const mockFetch = (async (input: URL | RequestInfo) => {
    requests.push(new URL(String(input)));
    return Response.json(requests.length === 1
      ? { response: { header: { resultCode: "03" } } }
      : observation("3", "20261126", "1100"));
  }) as typeof fetch;
  const state = await fetchSeoulWeather("test+key/with=symbols", now, mockFetch);
  assert.equal(state.snowing, true);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].searchParams.get("base_time"), "1200");
  assert.equal(requests[1].searchParams.get("base_time"), "1100");
  assert.equal(requests[0].searchParams.get("serviceKey"), "test+key/with=symbols");
  assert.equal(requests[0].searchParams.get("nx"), "59");
  assert.equal(requests[0].searchParams.get("ny"), "126");
});

test("temperature preserves negative and zero values, and rejects missing-data sentinels", () => {
  assert.equal(parseObservation(observation(), now).temperatureC, -2.5);
  for (const [raw, expected] of [["0", 0], ["10.4", 10.4], ["-999", null], ["", null], ["NaN", null]] as const) {
    const payload = observation();
    payload.response.body.items.item[1].obsrValue = raw;
    assert.equal(parseObservation(payload, now).temperatureC, expected);
  }
  const payload = observation();
  payload.response.body.items.item.pop();
  assert.equal(parseObservation(payload, now).temperatureC, null);
});

test("authentication, network, and non-JSON errors never become a snow result", async () => {
  await assert.rejects(fetchSeoulWeather("test", now,
    (async () => Response.json({ response: { header: { resultCode: "30" } } })) as typeof fetch));
  await assert.rejects(fetchSeoulWeather("test", now,
    (async () => { throw new Error("offline"); }) as typeof fetch));
  await assert.rejects(fetchSeoulWeather("test", now,
    (async () => new Response("<xml>error</xml>")) as typeof fetch));
});
