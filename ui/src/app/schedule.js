// Labels for a report agent's update schedule.

export const HOURS = [1, 3, 6, 12, 24];
export const localTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

// "08:00" -> "8:00 AM" in the viewer's locale
export function formatClock(hhmm = "08:00") {
  const [h, m] = hhmm.split(":").map(Number);
  const d = new Date();
  d.setHours(h || 0, m || 0, 0, 0);
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function scheduleLabel(schedule) {
  if (!schedule || schedule.kind === "off") return "Updates: Off";
  if (schedule.kind === "interval") return schedule.hours === 1 ? "Every hour" : `Every ${schedule.hours} hours`;
  if (schedule.kind === "daily") return `Daily at ${formatClock(schedule.time)}`;
  return "Updates: Off";
}

// "today 3:00 PM", "tomorrow 8:00 AM", or "Mon, Dec 8, 8:00 AM"
export function whenLabel(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(now)) / 86400000);
  if (diff === 0) return `today ${time}`;
  if (diff === 1) return `tomorrow ${time}`;
  return d.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
