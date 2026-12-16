import { hktDate } from './channels.mjs';

export { hktDate };
export const SOURCES = ['TVB', 'HOY', '港台', 'ViuTV'];
export function overlappingDates(item) {
  const dates = [];
  const end = Date.parse(item.end);
  for (let start = Date.parse(`${hktDate(item.start)}T00:00:00+08:00`); start < end; start += 86400000) dates.push(hktDate(start));
  return dates;
}
function invalidReason(item, channels) {
  if (!item?.id || typeof item.title !== 'string' || !item.title.trim()) return '欠缺節目 ID 或名稱';
  if (!channels.some(channel => channel.id === item.channelId)) return '頻道不屬於此來源';
  if (!Number.isFinite(Date.parse(item.start)) || !Number.isFinite(Date.parse(item.end))) return '無效開始或結束時間';
  if (Date.parse(item.end) <= Date.parse(item.start)) return '結束時間早過或等於開始時間';
  return null;
}
function identify(item) {
  return JSON.stringify({ channel: item?.channelId, id: item?.id, title: item?.title, start: item?.start, end: item?.end });
}

export function filterProgrammes(source, items, channels, warn = console.warn) {
  const sourceChannels = channels.filter(channel => channel.operator === source);
  const valid = [];
  const failures = [];
  for (const item of items) {
    const reason = invalidReason(item, sourceChannels);
    if (reason) {
      const message = `${reason} ${identify(item)}`;
      failures.push(message);
      warn(`${source}: ${message}`);
    } else valid.push(item);
  }
  if (failures.length && failures.length / items.length > 0.2) {
    return { items: [], error: `${failures.length}/${items.length} 節目無效，首條：${failures[0]}` };
  }
  return { items: valid };
}

export function mergeSchedules(archives, results, channels, checkedAt, warn = console.warn) {
  const errors = Object.fromEntries(Object.entries(results).map(([source, result]) => [source, result?.error]));
  const old = new Map();
  for (const archive of archives) {
    for (const item of archive.programmes) {
      const reason = invalidReason(item, channels);
      if (reason) warn(`Archive ${archive.date}: ${reason} ${identify(item)}`);
      else old.set(`${item.channelId}-${Date.parse(item.start)}`, { ...item });
    }
  }
  for (const source of SOURCES) {
    const result = results[source];
    if (!result?.items?.length) continue;
    const filtered = filterProgrammes(source, result.items, channels, warn);
    if (filtered.error) errors[source] = [errors[source], filtered.error].filter(Boolean).join('; ');
    for (const channel of channels.filter(c => c.operator === source)) {
      const items = filtered.items.filter(item => item.channelId === channel.id).sort((a,b) => Date.parse(a.start)-Date.parse(b.start));
      if (!items.length) continue;
      // Only replace the range actually returned by this channel. Preserve older archives.
      // Also drop a stale <=10-minute fragment that a revised start time would
      // otherwise leave behind after clamping (M-04); longer known programmes
      // in sparse-response holes are preserved.
      for (const [key, item] of old) {
        if (item.channelId !== channel.id) continue;
        const replaced = items.some(next => Date.parse(item.start) >= Date.parse(next.start) && Date.parse(item.start) < Date.parse(next.end));
        const staleFragment = item.fetchedAt !== checkedAt && items.some(next =>
          hktDate(item.start) === hktDate(next.start) &&
          Date.parse(item.start) < Date.parse(next.start) &&
          Date.parse(item.end) > Date.parse(next.start) &&
          Date.parse(next.start) - Date.parse(item.start) <= 10 * 60000);
        if (replaced || staleFragment) old.delete(key);
      }
      for (const item of items) old.set(`${item.channelId}-${Date.parse(item.start)}`, { ...item, fetchedAt: checkedAt });
    }
  }
  // Later same-day starts win. Cross-midnight carryovers remain visible.
  const clamps = new Map();
  const operators = new Map(channels.map(channel => [channel.id, channel.operator]));
  const timeline = new Map();
  for (const item of old.values()) {
    if (!timeline.has(item.channelId)) timeline.set(item.channelId, []);
    timeline.get(item.channelId).push(item);
  }
  for (const items of timeline.values()) {
    items.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    for (let i = 1; i < items.length; i++) {
      const previous = items[i - 1], current = items[i];
      const minutes = (Date.parse(previous.end) - Date.parse(current.start)) / 60000;
      if (minutes <= 0 || hktDate(current.start) !== hktDate(previous.start)) continue;
      const source = operators.get(previous.channelId);
      warn(`${source}: clamp ${identify(previous)} → ${current.start}`);
      previous.end = current.start;
      previous.endEstimated = true;
      if (current.fetchedAt === checkedAt || previous.fetchedAt === checkedAt) {
        const total = clamps.get(source) ?? { count: 0, minutes: 0 };
        total.count++;
        total.minutes += minutes;
        clamps.set(source, total);
      }
    }
  }
  for (const [source, { count, minutes }] of clamps) {
    if (count > 10 || minutes > 60) {
      errors[source] = [errors[source], `clamp ${count} 次，共 ${minutes} 分鐘`].filter(Boolean).join('; ');
    }
  }
  const grouped = new Map(archives.map(a => [a.date, []]));
  for (const item of old.values()) {
    for (const date of overlappingDates(item)) {
      if (!grouped.has(date)) grouped.set(date, []);
      grouped.get(date).push(item);
    }
  }
  const archiveByDate = new Map(archives.map(archive => [archive.date, archive]));
  const checkedDate = hktDate(checkedAt);
  const errorWindowStart = hktDate(Date.parse(`${checkedDate}T12:00:00+08:00`) - 86400000);
  return [...grouped].sort(([a],[b])=>a.localeCompare(b)).map(([date, programmes]) => {
    programmes.sort((a,b)=>Date.parse(a.start)-Date.parse(b.start)||a.channelId.localeCompare(b.channelId));
    const start = Date.parse(`${date}T00:00:00+08:00`), end = start + 86400000;
    const sourceStatus = Object.fromEntries(SOURCES.map(source => {
      const sourceChannels = channels.filter(c=>c.operator===source);
      const channelStatus = Object.fromEntries(sourceChannels.map(channel => {
        const items = programmes.filter(p=>p.channelId===channel.id);
        let cursor = start, complete = true;
        for (const item of items) {
          if (item.endEstimated) complete = false;
          if (Date.parse(item.start) > cursor || (Date.parse(item.start) < cursor && cursor > start)) complete = false;
          cursor = Math.max(cursor, Date.parse(item.end));
        }
        complete = complete && cursor >= end;
        const refreshed = items.length > 0 && items.some(item => item.fetchedAt === checkedAt) && items.every(item => Date.parse(item.start) < start || item.fetchedAt === checkedAt);
        const dayItems = items.filter(item => Date.parse(item.start) >= start);
        const freshness = dayItems.length ? dayItems : items;
        const lastSuccessAt = freshness.length && freshness.every(item => item.fetchedAt) ? freshness.map(item => item.fetchedAt).sort()[0] : null;
        return [channel.id, { count: items.length, complete, lastSuccessAt, refreshed }];
      }));
      const statuses = Object.values(channelStatus);
      // Current-run errors belong to the fetch window (yesterday onwards);
      // pure historical archives keep their own recorded error (M-05).
      const error = date >= errorWindowStart
        ? errors[source] ?? null
        : archiveByDate.get(date)?.sourceStatus?.[source]?.error ?? null;
      return [source, { complete: statuses.every(s=>s.complete), refreshed: statuses.every(s=>s.refreshed), error, channels: channelStatus }];
    }));
    // Legacy timestamps describe a whole run, so never use them as proof of source freshness.
    const times = Object.values(sourceStatus).flatMap(s=>Object.values(s.channels).map(c=>c.lastSuccessAt)).filter(Boolean);
    const updatedAt = times.length === channels.length ? times.sort()[0] ?? null : null;
    return { date, updatedAt, checkedAt, channels, programmes, sourceStatus };
  });
}
export function validateSchedules(schedules) {
  for (const schedule of schedules) {
    const ids = new Set();
    for (const item of schedule.programmes) {
      if (invalidReason(item, schedule.channels) || !overlappingDates(item).includes(schedule.date) || ids.has(item.id)) throw new Error(`Invalid or duplicate programme ${item.id} on ${schedule.date}`);
      ids.add(item.id);
    }
    for (const channel of schedule.channels) {
      const items = schedule.programmes.filter(p=>p.channelId===channel.id).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
      for (let i=1;i<items.length;i++) if (Date.parse(items[i].start)<Date.parse(items[i-1].end) && hktDate(items[i-1].start) === hktDate(items[i].start)) throw new Error(`Overlapping programmes on ${channel.id}: ${identify(items[i-1])} / ${identify(items[i])}`);
    }
  }
}
