import { hktDate } from "./channels.mjs";

export function createLatestRequest() {
  let generation = 0;
  return function begin() {
    const current = ++generation;
    const controller = new AbortController();
    return { signal: controller.signal, isCurrent: () => current === generation && !controller.signal.aborted, cancel: () => controller.abort() };
  };
}
export function liveProgramme(programmes, now) {
  return programmes.find(p => Date.parse(p.start) <= now && Date.parse(p.end) > now) ?? null;
}
export function initialChannels(mobile, selected) {
  return mobile ? ['tvb-81', ...selected.filter(id=>id !== 'tvb-81')] : selected;
}

export function selectChannelSlot(current, slot, channelId) {
  const next = [...current];
  const duplicateSlot = next.findIndex((id, index) => id === channelId && index !== slot);
  if (duplicateSlot >= 0) next[duplicateSlot] = next[slot] ?? "";
  next[slot] = channelId;
  return next;
}


export function isValidDateString(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? "")) return false;
  const parsed = new Date(`${value}T12:00:00+08:00`);
  return Number.isFinite(parsed.getTime()) && hktDate(parsed) === value;
}

export function displayDate(date, today) {
  const safeDate = isValidDateString(date) ? date : today;
  const label = new Intl.DateTimeFormat("zh-HK", {
    timeZone: "Asia/Hong_Kong",
    month: "long",
    day: "numeric",
    weekday: "long",
  }).format(new Date(`${safeDate}T12:00:00+08:00`));
  return safeDate === today ? `今日 · ${label}` : label;
}

export function dayShort(date) {
  if (!isValidDateString(date)) return "—";
  return new Intl.DateTimeFormat("zh-HK", {
    timeZone: "Asia/Hong_Kong",
    weekday: "short",
  }).format(new Date(`${date}T12:00:00+08:00`));
}

export function formatHktTime(value) {
  return new Intl.DateTimeFormat("zh-HK", {
    timeZone: "Asia/Hong_Kong",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
}

export function programmeMeta(programme) {
  const minutes = Math.max(1, Math.round((Date.parse(programme.end) - Date.parse(programme.start)) / 60000));
  const estimated = programme.endEstimated ? "（結束時間估計）" : "";
  return `${formatHktTime(programme.start)}-${formatHktTime(programme.end)} (${minutes}分鐘)${estimated}`;
}

export function minutesSinceHktMidnight(now) {
  const today = hktDate(new Date(now));
  return Math.floor((now - Date.parse(`${today}T00:00:00+08:00`)) / 60000);
}
