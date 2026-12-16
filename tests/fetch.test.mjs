import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { channels, checkCoverage, fetchText, fetchTVB, fetchHOY, fetchRTHK, fetchViuTV, main } from "../scripts/fetch-schedules.mjs";
import { filterProgrammes, mergeSchedules, SOURCES, validateSchedules } from "../lib/schedules.mjs";

const fixture = name => readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const now = new Date("2026-12-08T04:00:00Z");
const warn = () => {};

test("TVB only marks the terminal end estimated, leaving equal starts for validation", async () => {
  const rows = (await fetchTVB(() => fixture("tvb.json"))).filter(row => row.channelId === "tvb-81");
  assert.deepEqual(rows.map(row => !!row.endEstimated), [false, false, false, true]);
  assert.equal(rows[0].end, rows[1].start);
  assert.equal(rows[1].end, rows[1].start);
  assert.equal(Date.parse(rows[3].end) - Date.parse(rows[3].start), 60_000);
  assert.equal(filterProgrammes("TVB", rows, channels, warn).items.length, 0);
});

test("HOY parses explicit XML times, including cross-midnight and zero-duration input", async () => {
  const rows = await fetchHOY(url => url.includes("api2.hoy.tv")
    ? JSON.stringify({ data: [{ videos: { id: 77 }, epg: "fixture.xml" }] })
    : fixture("hoy.xml"));
  assert.equal(rows[0].end, "2026-12-09T00:30:00+08:00");
  assert.equal(rows[1].start, rows[1].end);
  assert.equal(rows[2].title, "007");
});

test("RTHK midnight-only full day, placeholder dedupe, estimated end and equal daytime rejection", async () => {
  const rows = (await fetchRTHK(() => fixture("rthk.html"))).filter(row => row.channelId === "rthk-33");
  assert.deepEqual(rows.map(row => row.title), ["跨午夜節目", "無效時段", "欠缺結束時間", "全日節目"]);
  assert.equal(rows[0].end, "2026-12-08T01:00:00+08:00");
  assert.equal(rows[2].endEstimated, true);
  assert.equal(Date.parse(rows[2].end) - Date.parse(rows[2].start), 30 * 60_000);
  assert.equal(rows[3].end, "2026-12-10T00:00:00+08:00");
  const messages = [];
  const filtered = filterProgrammes("港台", [...rows, rows[3]], channels, message => messages.push(message));
  assert.ok(filtered.items.every(row => row.title !== "無效時段"));
  assert.match(messages[0], /rthk-33.*無效時段/);
});

test("ViuTV uses supplied English title when Chinese title is empty", async () => {
  const rows = await fetchViuTV(() => fixture("viu.html"));
  assert.equal(rows[0].title, "DW Evening News");
  assert.equal(rows[0].start, "2026-12-08T10:00:00.000Z");
  assert.equal(rows[0].end, "2026-12-08T10:30:00.000Z");
  assert.equal(rows[1].start, rows[1].end);
  assert.equal(rows[2].title, "尾項節目");
  assert.equal(rows[2].endEstimated, true);
  assert.equal(Date.parse(rows[2].end) - Date.parse(rows[2].start), 30 * 60_000);
});

test("invalid source JSON is isolated per channel and reported", async () => {
  const rows = await fetchTVB(async () => "{");
  assert.equal(rows.length, 0);
  assert.equal(rows.errors.length, 4);
});

test("one failing channel does not discard the rest of the operator", async () => {
  const rows = await fetchTVB(url => url.includes("network_code=J")
    ? Promise.reject(new Error("fixture channel outage"))
    : fixture("tvb.json"));
  assert.ok(rows.length > 0);
  assert.ok(rows.every(row => row.channelId !== "tvb-81"));
  assert.match(rows.errors[0], /tvb-81/);
});

test("fetchText retries with backoff before succeeding", async () => {
  const original = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = async () => {
    attempts += 1;
    if (attempts < 3) throw new Error("fixture network error");
    return { ok: true, text: async () => "ok" };
  };
  try {
    assert.equal(await fetchText("https://example.invalid/"), "ok");
    assert.equal(attempts, 3);
  } finally {
    globalThis.fetch = original;
  }
});

const programme = (channelId, start, end) => ({ id: `${channelId}-${start}`, channelId, title: "節目", start, end });

test("clamp logs old/new times, keeps both programmes, and flags excessive duration", () => {
  const sourceChannels = channels.filter(channel => channel.id === "tvb-81");
  const rows = [
    programme("tvb-81", "2026-12-08T00:00:00+08:00", "2026-12-08T05:00:00+08:00"),
    programme("tvb-81", "2026-12-08T01:00:00+08:00", "2026-12-08T03:00:00+08:00"),
  ];
  const messages = [];
  const result = mergeSchedules([], { TVB: { items: rows } }, sourceChannels, now.toISOString(), message => messages.push(message));
  validateSchedules(result);
  assert.equal(result[0].programmes[0].end, rows[1].start);
  assert.equal(result[0].programmes[0].endEstimated, true);
  assert.match(result[0].sourceStatus.TVB.error, /240 分鐘/);
  assert.match(messages[0], /tvb-81.*05:00:00.*01:00:00/);
});

test("coverage reports vanished channels and compares counts to healthy archive history", () => {
  const sourceChannels = channels.filter(channel => channel.operator === "ViuTV");
  const rows = [programme("viu-96", "2026-12-08T00:00:00+08:00", "2026-12-10T00:00:00+08:00")];
  const archives = ["05", "06", "07"].map(day => ({
    date: `2026-12-${day}`, programmes: Array(10).fill(rows[0]),
    sourceStatus: { ViuTV: { channels: { "viu-96": { refreshed: true } } } },
  }));
  const errors = checkCoverage(rows, sourceChannels, ["2026-12-08", "2026-12-09"], archives);
  assert.equal(errors.length, 4);
  assert.ok(errors.some(error => /viu-96.*中位數 10/.test(error)));
  assert.ok(errors.some(error => /viu-99.*0 條/.test(error)));
});

const rows = channels.map(channel => programme(channel.id, "2026-12-08T00:00:00+08:00", "2026-12-10T00:00:00+08:00"));
const success = name => async () => rows.filter(row => channels.find(channel => channel.id === row.channelId).operator === name);
const fail = async () => { throw new Error("fixture outage"); };

for (const mode of ["normal", "partial", "failed"]) {
  test(`main returns expected status with ${mode} sources`, async t => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "hktv-test-"));
    t.after(() => rm(dataDir, { recursive: true, force: true }));
    const sources = Object.fromEntries(SOURCES.map(name => [name, mode === "failed" || (mode === "partial" && name === "HOY") ? fail : success(name)]));
    assert.equal(await main({ dataDir, sources, now }), mode === "normal" ? 0 : mode === "partial" ? 2 : 1);
    if (mode === "failed") return assert.deepEqual(await readdir(dataDir), []);
    const index = JSON.parse(await readFile(path.join(dataDir, "index.json"), "utf8"));
    assert.equal(index.dates.length, 2);
    assert.equal(index.errors.length, mode === "partial" ? 1 : 0);
    const day = JSON.parse(await readFile(path.join(dataDir, "2026-12-08.json"), "utf8"));
    assert.equal(day.programmes.length, mode === "partial" ? 11 : 14);
    assert.equal(day.updatedAt, mode === "partial" ? null : now.toISOString());
  });
}

test("readable archives and fresh data survive corrupt JSON, only dated archives expire", async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "hktv-test-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await writeFile(path.join(dataDir, "2026-12-08.json"), "{");
  await writeFile(path.join(dataDir, "2026-07-01.json"), "{}");
  await writeFile(path.join(dataDir, "hold.json"), "{}");
  const sources = Object.fromEntries(SOURCES.map(name => [name, success(name)]));
  assert.equal(await main({ dataDir, sources, now }), 2);
  const files = await readdir(dataDir);
  assert.ok(files.includes("hold.json"));
  assert.ok(!files.includes("2026-07-01.json"));
  assert.ok(files.some(file => file.startsWith("2026-12-08.json.corrupt-")));
  assert.ok(!files.some(file => file.endsWith(".tmp")));
  // Quarantined corrupt archive is not re-reported on the next run.
  assert.equal(await main({ dataDir, sources, now }), 0);
  const day = JSON.parse(await readFile(path.join(dataDir, "2026-12-08.json"), "utf8"));
  assert.equal(day.programmes.length, 14);
});

test("a bad row below the cutoff is isolated and the footer time follows the oldest channel", () => {
  const sourceChannels = channels.filter(channel => ["tvb-81", "viu-96"].includes(channel.id));
  const oldTime = "2026-12-08T01:00:00.000Z";
  const old = {
    ...programme("viu-96", "2026-12-08T00:00:00+08:00", "2026-12-09T00:00:00+08:00"),
    fetchedAt: oldTime,
  };
  const tvb = Array.from({ length: 4 }, (_, hour) =>
    programme("tvb-81", `2026-12-08T0${hour}:00:00+08:00`, `2026-12-08T0${hour + 1}:00:00+08:00`));
  const invalid = { ...tvb[0], title: "壞資料", end: tvb[0].start };
  const messages = [];
  const [day] = mergeSchedules([{ date: "2026-12-08", programmes: [old] }], {
    TVB: { items: [...tvb, invalid] }, ViuTV: { error: "fixture outage" },
  }, sourceChannels, now.toISOString(), message => messages.push(message));
  assert.equal(day.programmes.length, 5);
  assert.equal(day.sourceStatus.TVB.error, null);
  assert.equal(day.updatedAt, oldTime);
  assert.match(messages[0], /tvb-81.*壞資料/);
});
