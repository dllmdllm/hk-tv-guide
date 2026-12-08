import { load } from "cheerio";
import { XMLParser } from "fast-xml-parser";
import { mkdir, readdir, readFile, appendFile, open, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import process from "node:process";

import { filterProgrammes, mergeSchedules, overlappingDates, validateSchedules } from "../lib/schedules.mjs";

const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, "public", "data");
const TZ_SUFFIX = "+08:00";
const parser = new XMLParser({ ignoreAttributes: false, trimValues: true });

export const channels = [
  ...[31, 32, 33, 34, 35].map((number) => ({ id: `rthk-${number}`, number, name: `港台電視 ${number}`, operator: "港台", accent: "#31c48d", sourceUrl: `https://www.rthk.hk/timetable/tv${number}` })),
  ...[76, 77, 78].map((number) => ({ id: `hoy-${number}`, number, name: `HOY ${number}`, operator: "HOY", accent: "#ff9f43", sourceUrl: "https://hoy.tv/live" })),
  { id: "tvb-81", number: 81, name: "翡翠台", operator: "TVB", accent: "#36a3ff", sourceUrl: "https://programme.tvb.com/" },
  { id: "tvb-82", number: 82, name: "TVB Plus", operator: "TVB", accent: "#36a3ff", sourceUrl: "https://programme.tvb.com/" },
  { id: "tvb-83", number: 83, name: "無綫新聞台", operator: "TVB", accent: "#36a3ff", sourceUrl: "https://programme.tvb.com/" },
  { id: "tvb-84", number: 84, name: "明珠台", operator: "TVB", accent: "#36a3ff", sourceUrl: "https://programme.tvb.com/" },
  { id: "viu-96", number: 96, name: "ViuTVsix", operator: "ViuTV", accent: "#ffd84d", sourceUrl: "https://viu.tv/epg" },
  { id: "viu-99", number: 99, name: "ViuTV", operator: "ViuTV", accent: "#ffd84d", sourceUrl: "https://viu.tv/epg" },
];

function hktDate(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function shiftDate(date, days) {
  const value = new Date(`${date}T12:00:00${TZ_SUFFIX}`);
  value.setUTCDate(value.getUTCDate() + days);
  return hktDate(value);
}

function compactDate(date) { return date.replaceAll("-", ""); }
function iso(localDateTime) { return `${String(localDateTime ?? "").replace(" ", "T")}${TZ_SUFFIX}`; }
function clean(value = "") { return String(value).replace(/\s+/g, " ").trim(); }
function list(value) { return value == null ? [] : Array.isArray(value) ? value : [value]; }

export async function fetchText(url, options = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, {
        ...options,
        headers: {
          "user-agent": "HKTVGuide/1.0 (+https://github.com/)",
          accept: "text/html,application/json,application/xml,text/xml,*/*",
          ...options.headers,
        },
        signal: AbortSignal.timeout(35_000),
      });
      if (!response.ok) throw new Error(`${response.status} ${url}`);
      return await response.text();
    } catch (error) {
      console.warn(`[${new Date().toISOString()}] ${url}: attempt ${attempt + 1}/3: ${error.message}`);
      if (attempt === 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
}

export async function fetchTVB(getText = fetchText) {
  const map = [
    { id: "tvb-81", network: "J" }, { id: "tvb-82", network: "B" },
    { id: "tvb-83", network: "C" }, { id: "tvb-84", network: "P" },
  ];
  const today = hktDate();
  const from = compactDate(shiftDate(today, -1));
  const to = compactDate(shiftDate(today, 7));
  const headers = { origin: "https://www.mytvsuper.com", referer: "https://www.mytvsuper.com/" };
  const result = [];

  for (const channel of map) {
    const url = `https://content-api.mytvsuper.com/v1/epg?epg_platform=web&country_code=HK&network_code=${channel.network}&from=${from}&to=${to}`;
    const payload = JSON.parse(await getText(url, { headers }));
    const items = payload.flatMap((group) => list(group.item)).flatMap((day) => list(day.epg));
    items.forEach((item, index) => {
      const next = items[index + 1];
      const start = iso(item.start_datetime);
      const end = next?.start_datetime ? iso(next.start_datetime) : estimatedTime(start, 60_000);
      result.push({
        id: `${channel.id}-${new Date(start).getTime()}`,
        channelId: channel.id,
        title: clean(item.programme_title_tc),
        start,
        end,
        endEstimated: true,
        description: clean(item.episode_synopsis_tc),
        source: "TVB",
      });
    });
  }
  return result;
}

export async function fetchHOY(getText = fetchText) {
  const channelPayload = JSON.parse(await getText("https://api2.hoy.tv/api/v3/a/channel"));
  const result = [];
  for (const rawChannel of list(channelPayload.data)) {
    const number = Number(rawChannel.videos?.id);
    if (![76, 77, 78].includes(number) || !rawChannel.epg) continue;
    const xml = parser.parse(await getText(rawChannel.epg));
    const items = list(xml.ProgramGuide?.Channel).flatMap((channel) => list(channel.EpgItem));
    for (const item of items) {
      const title = clean(item.EpisodeInfo?.EpisodeShortDescription || item.ProgramInfo?.ProgramTitle);
      const start = iso(item.EpgStartDateTime);
      result.push({
        id: `hoy-${number}-${new Date(start).getTime()}`,
        channelId: `hoy-${number}`,
        title,
        start,
        end: iso(item.EpgEndDateTime),
        description: clean(item.EpisodeInfo?.EpisodeLongDescription),
        source: "HOY",
      });
    }
  }
  return result;
}

export async function fetchRTHK(getText = fetchText) {
  const result = [];
  for (const number of [31, 32, 33, 34, 35]) {
    const html = await getText(`https://www.rthk.hk/timetable/tv${number}`);
    const $ = load(html);
    $(".slideBlock[date]").each((_, dayBlock) => {
      const rawDate = $(dayBlock).attr("date") || "";
      if (!/^\d{8}$/.test(rawDate)) return;
      const date = `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`;
      $(dayBlock).find(".shdBlock").each((__, row) => {
        const times = $(row).find(".shTimeBlock .timeDis").map((___, node) => clean($(node).text())).get().filter((value) => /^\d{2}:\d{2}$/.test(value));
        const title = clean($(row).find(".shTitle a").first().text());
        const start = iso(`${date} ${times[0]}:00`);
        let endDate = date;
        // Only the midnight pair denotes a full day. Other equal times
        // reach the common filter as zero-length rows.
        if (times[1] && (times[1] < times[0] || (times[0] === "00:00" && times[1] === "00:00"))) endDate = shiftDate(date, 1);
        const end = times[1] ? iso(`${endDate} ${times[1]}:00`) : estimatedTime(start, 30 * 60_000);
        result.push({
          id: `rthk-${number}-${new Date(start).getTime()}`,
          channelId: `rthk-${number}`,
          title,
          start,
          end,
          ...(!times[1] ? { endEstimated: true } : {}),
          description: clean($(row).find(".shSubTitle a").first().text()),
          source: "港台",
        });
      });
    });
  }
  const byChannel = new Map();
  return result.sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).filter(entry => {
    const previous = byChannel.get(entry.channelId);
    if (previous && entry.start.slice(11, 16) === "00:00" &&
        Date.parse(entry.end) > Date.parse(entry.start) && Date.parse(previous.start) < Date.parse(entry.start) &&
        previous.start.slice(0, 10) !== entry.start.slice(0, 10) && previous.end === entry.end) return false;
    byChannel.set(entry.channelId, entry);
    return true;
  });
}

export function extractJsonObjects(text) {
  const objects = [];
  const stack = [];
  let inString = false;
  let escaped = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === "{") stack.push(index);
    else if (character === "}" && stack.length) {
      const start = stack.pop();
      try { objects.push(JSON.parse(text.slice(start, index + 1))); } catch {}
    }
  }
  return objects;
}

export function extractNextFlightData(html) {
  const $ = load(html);
  const chunks = [];
  $("script").each((_, script) => {
    const content = $(script).html() || "";
    const marker = content.indexOf("self.__next_f.push(");
    if (marker < 0) return;
    const start = content.indexOf("[", marker);
    const end = content.lastIndexOf("]");
    if (start < 0 || end < start) return;
    try {
      const payload = JSON.parse(content.slice(start, end + 1));
      if (typeof payload[1] === "string") chunks.push(payload[1]);
    } catch {}
  });
  return chunks.join("");
}

export async function fetchViuTV(getText = fetchText) {
  const result = [];
  for (const slug of ["99", "96"]) {
    const html = await getText(`https://viu.tv/epg/${slug}`);
    const flightData = extractNextFlightData(html);
    for (const item of extractJsonObjects(flightData)) {
      const number = Number(item.channelId);
      if (number !== Number(slug) || !("start" in item || "end" in item)) continue;
      const start = epochTime(item.start);
      const title = clean(item.zh_HK?.program_title) || clean(item.en_HK?.program_title) || clean(item.program_title);
      const episode = clean(item.zh_HK?.episode_name) || clean(item.en_HK?.episode_name);
      result.push({
        id: `viu-${number}-${item.start}`,
        channelId: `viu-${number}`,
        title: clean(episode && episode !== "NA" ? `${title}｜${episode}` : title),
        start,
        end: epochTime(item.end),
        description: clean(item.zh_HK?.short_synopsis) || clean(item.en_HK?.short_synopsis) || clean(item.short_synopsis),
        source: "ViuTV",
      });
    }
  }
  return result;
}

function epochTime(value) {
  if (!Number.isFinite(value)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function estimatedTime(start, adjustment) {
  return epochTime(Date.parse(start) + adjustment);
}

const fetchers = { TVB: fetchTVB, HOY: fetchHOY, 港台: fetchRTHK, ViuTV: fetchViuTV };
const archivePattern = /^\d{4}-\d{2}-\d{2}\.json$/;

export async function writeJsonAtomic(filename, value) {
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, "wx");
    try {
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, filename);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function checkCoverage(items, sourceChannels, dates, archives) {
  const fresh = new Map(dates.map(date => [date, new Map()]));
  for (const item of items) {
    for (const date of overlappingDates(item)) {
      const counts = fresh.get(date);
      if (!counts) continue;
      if (!counts.has(item.channelId)) counts.set(item.channelId, new Set());
      counts.get(item.channelId).add(Date.parse(item.start));
    }
  }
  const history = archives.filter(archive => archive.date < dates[0]).slice(-7);
  return dates.flatMap(date => sourceChannels.flatMap(channel => {
    const count = fresh.get(date).get(channel.id)?.size ?? 0;
    if (!count) return [`${channel.id} ${date}: 0 條新節目`];
    const counts = history.filter(archive => archive.sourceStatus?.[channel.operator]?.channels?.[channel.id]?.refreshed)
      .map(archive => archive.programmes.filter(item => item.channelId === channel.id).length)
      .filter(Boolean).sort((a, b) => a - b);
    const median = counts[Math.floor(counts.length / 2)];
    return counts.length >= 3 && count < median / 2 ? [`${channel.id} ${date}: ${count} 條，歷史中位數 ${median}`] : [];
  }));
}

export async function main({ dataDir = DATA_DIR, sources = fetchers, now = new Date(), progressFile = process.env.HKTV_ARCHIVE_PROGRESS } = {}) {
  await mkdir(dataDir, { recursive: true });
  const checkedAt = now.toISOString();
  const today = hktDate(now);
  const retainFrom = shiftDate(today, -89);
  const dates = [today, shiftDate(today, 1)];
  const names = (await readdir(dataDir, { withFileTypes: true }))
    .filter(entry => entry.isFile() && archivePattern.test(entry.name)).map(entry => entry.name).sort();
  const expired = names.filter(name => name.slice(0, 10) < retainFrom);
  const archiveErrors = [];
  const archives = (await Promise.all(names.filter(name => name.slice(0, 10) >= retainFrom).map(async name => {
    try {
      const archive = JSON.parse(await readFile(path.join(dataDir, name), "utf8"));
      if (archive?.date !== name.slice(0, 10) || !Array.isArray(archive.programmes)) throw new Error("未符合 archive 格式");
      return archive;
    } catch (error) {
      archiveErrors.push(`${name}: ${error.message}`);
      return null;
    }
  }))).filter(Boolean);
  const warn = message => console.warn(`[${new Date().toISOString()}] ${message}`);
  const results = Object.fromEntries(await Promise.all(Object.entries(sources).map(async ([name, fetcher]) => {
    try {
      const result = filterProgrammes(name, await fetcher(), channels, warn);
      if (!result.error) {
        const coverage = checkCoverage(result.items, channels.filter(channel => channel.operator === name), dates, archives);
        if (coverage.length) result.error = coverage.join("; ");
      }
      console.log(`${name}: ${result.items.length}`);
      return [name, result];
    } catch (error) {
      warn(`${name}: ${error.message}`);
      return [name, { error: error.message }];
    }
  })));
  const errors = [...archiveErrors, ...Object.entries(results).filter(([, result]) => result.error)
    .map(([name, result]) => `${name}: ${result.error}`)];
  if (!Object.values(results).some(result => result.items?.length)) {
    warn(`所有資料來源均失敗，保留現有資料。 ${errors.join("; ")}`);
    return 1;
  }
  const schedules = mergeSchedules(archives, results, channels, checkedAt, warn).filter(schedule => schedule.date >= retainFrom);
  for (const schedule of schedules) {
    for (const [name, status] of Object.entries(schedule.sourceStatus)) {
      const message = `${name}: ${status.error}`;
      if (status.error && !errors.includes(message)) errors.push(message);
    }
  }
  validateSchedules(schedules);
  for (const schedule of schedules) await writeJsonAtomic(path.join(dataDir, `${schedule.date}.json`), schedule);
  await writeJsonAtomic(path.join(dataDir, "index.json"), { updatedAt: checkedAt, dates: schedules.map(schedule => schedule.date), errors });
  if (expired.length) {
    const sizes = await Promise.all(expired.map(name => stat(path.join(dataDir, name))));
    const message = `[${checkedAt}] archive 保留 90 日，將刪除 ${expired.length} 個日期檔，共 ${sizes.reduce((total, file) => total + file.size, 0)} bytes`;
    if (progressFile) await appendFile(progressFile, `- ${message}\n`);
    console.log(message);
    for (const name of expired) await rm(path.join(dataDir, name));
  }
  if (errors.length) warn(`Partial update: ${errors.join("; ")}`);
  return errors.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(`[${new Date().toISOString()}] ${error.stack}`);
    process.exitCode = 1;
  }
}
