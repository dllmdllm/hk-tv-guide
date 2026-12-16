import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { hktDate } from "../lib/schedules.mjs";

const root = new URL("../public/data/", import.meta.url);

async function loadSchedule(date) {
  return JSON.parse(await readFile(new URL(`${date}.json`, root), "utf8"));
}

function assertValidSchedule(schedule) {
  assert.equal(schedule.channels.length, 14);
  assert.ok(schedule.programmes.length > 0);
  for (const item of schedule.programmes) {
    assert.ok(item.title);
    assert.ok(schedule.channels.some((channel) => channel.id === item.channelId));
    assert.ok(new Date(item.end) > new Date(item.start));
  }
  for (const channel of schedule.channels) {
    const programmes = schedule.programmes
      .filter((item) => item.channelId === channel.id)
      .sort((a, b) => new Date(a.start) - new Date(b.start));
    for (let index = 1; index < programmes.length; index += 1) {
      assert.ok(
        hktDate(programmes[index].start) !== hktDate(programmes[index - 1].start) ||
          new Date(programmes[index].start) >= new Date(programmes[index - 1].end),
        `${channel.name} programmes overlap around ${programmes[index].start}`,
      );
    }
  }
}

test("schedule index contains dated archives", async () => {
  const index = JSON.parse(await readFile(new URL("index.json", root), "utf8"));
  assert.ok(index.dates.length >= 1);
  assert.ok(index.dates.every((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)));
});

test("today, tomorrow and latest schedules are present and valid", async () => {
  const index = JSON.parse(await readFile(new URL("index.json", root), "utf8"));
  const today = hktDate();
  const tomorrow = hktDate(Date.parse(`${today}T12:00:00+08:00`) + 86400000);
  // A stale clean clone (data not refreshed) only validates its latest
  // archive; the production test gate sets HKTV_REQUIRE_TODAY=1 (N-03).
  const dates = process.env.HKTV_REQUIRE_TODAY === "1" || index.dates.includes(today)
    ? [today, tomorrow, index.dates.at(-1)]
    : [index.dates.at(-1)];
  for (const date of dates) {
    assert.ok(index.dates.includes(date), `index missing ${date}`);
    assertValidSchedule(await loadSchedule(date));
  }
  if (index.dates.includes(today)) {
    const todaySchedule = await loadSchedule(today);
    assert.ok(todaySchedule.programmes.length > 0, "today must not be empty");
  }
});
