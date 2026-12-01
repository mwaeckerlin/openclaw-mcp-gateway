type JsonObject = Record<string, unknown>;

export interface ParsedLogLine {
  time?: string;
  level?: string;
  subsystem?: string;
  module?: string;
  plugin?: string;
  message: string;
  raw: string;
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeParseRecord(text: string): JsonObject | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function metaName(raw: unknown): { subsystem?: string; module?: string; plugin?: string } {
  const record = typeof raw === "string" ? safeParseRecord(raw) : undefined;
  if (!record) return {};
  const text = (key: string): string | undefined => (typeof record[key] === "string" ? (record[key] as string) : undefined);
  return { subsystem: text("subsystem"), module: text("module"), plugin: text("plugin") };
}

function numberedMessage(record: JsonObject): string {
  const parts: string[] = [];
  for (const key of Object.keys(record)) {
    if (!/^\d+$/.test(key)) continue;
    const value = record[key];
    if (typeof value === "string") parts.push(value);
    else if (value !== null && value !== undefined) parts.push(JSON.stringify(value));
  }
  return parts.join(" ");
}

/** a line of the gateway log file as the OpenClaw log reader reads it, or undefined for a line that is no JSON record */
export function parseLogLine(line: string): ParsedLogLine | undefined {
  const record = safeParseRecord(line);
  if (!record) return undefined;
  const meta = isRecord(record._meta) ? record._meta : undefined;
  let names = metaName(meta?.name);
  if (meta?.name !== record["0"]) {
    const fromFirst = metaName(record["0"]);
    names = {
      subsystem: names.subsystem ?? fromFirst.subsystem,
      module: names.module ?? fromFirst.module,
      plugin: names.plugin ?? fromFirst.plugin
    };
  }
  const level = typeof meta?.logLevelName === "string" ? meta.logLevelName : record.level;
  return {
    time: typeof record.time === "string" ? record.time : typeof meta?.date === "string" ? meta.date : undefined,
    level: typeof level === "string" && level.trim() ? level.trim().toLowerCase() : undefined,
    subsystem: names.subsystem ?? (typeof record.subsystem === "string" ? record.subsystem : undefined),
    module: names.module,
    plugin: names.plugin,
    message: typeof record.message === "string" ? record.message : numberedMessage(record),
    raw: line
  };
}

/** a time as ISO 8601: in UTC, or with the offset of the time zone of this process */
export function formatLogTime(time: string, localTime: boolean): string {
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return time;
  if (!localTime) return date.toISOString();
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const pad = (value: number, width = 2): string => String(Math.trunc(Math.abs(value))).padStart(width, "0");
  return (
    `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}` +
    `${sign}${pad(offset / 60)}:${pad(offset % 60)}`
  );
}

/** the line as the OpenClaw log reader prints it without colour: time, level, subsystem and message */
export function plainLogLine(line: string, localTime: boolean): string {
  const parsed = parseLogLine(line);
  if (!parsed) return line;
  let message = parsed.message;
  if (message === "") {
    const record = safeParseRecord(line) ?? {};
    const numbered = Object.entries(record).filter(([key]) => /^\d+$/.test(key));
    message = numbered.length > 0 && numbered.every(([, value]) => value === "" || value === null) ? "" : line;
  }
  const time = parsed.time ? formatLogTime(parsed.time, localTime) : "";
  return [time, parsed.level ?? "", parsed.subsystem ?? parsed.module ?? parsed.plugin ?? "", message].filter(Boolean).join(" ").trim();
}

/** the line as the record the OpenClaw log reader prints with its JSON option; its time stays as logged */
export function jsonLogLine(line: string): JsonObject {
  const parsed = parseLogLine(line);
  if (!parsed) return { type: "raw", raw: line };
  return { type: "log", ...parsed };
}
