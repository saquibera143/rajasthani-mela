import { NextRequest, NextResponse } from "next/server";
import { Db, Document } from "mongodb";
import { ensureScannerIndexes, getDatabase } from "@/lib/mongodb";
import { EVENT_DATES } from "@/lib/event-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEADERS = [
  "Ticket ID",
  "Attendee Name",
  "Registration ID",
  "Ticket Category",
  "Scan Type (Gate/Dinner)",
  "Scan Date",
  "Scan Time",
  "Scan Status",
  "Scanner/User",
] as const;

function requestedDate(req: NextRequest) {
  const date = req.nextUrl.searchParams.get("date") || "";
  return (EVENT_DATES as readonly string[]).includes(date) ? date : null;
}

function indiaBounds(date: string) {
  // Asia/Kolkata is UTC+05:30. These boundaries avoid DST and server timezone assumptions.
  const start = new Date(`${date}T00:00:00+05:30`);
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + 1, 0, 0, 0));
  const nextIndia = new Date(next.getTime() - 5.5 * 60 * 60 * 1000);
  return { start, end: nextIndia };
}

function dateFilter(date: string) {
  const { start, end } = indiaBounds(date);
  return {
    eventDate: date,
    checkin_time: { $gte: start, $lt: end },
  };
}

function csvCell(value: unknown) {
  const text = value === null || value === undefined ? "" : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function csvRow(values: readonly unknown[]) {
  return values.map(csvCell).join(",");
}

function formatIndia(value: unknown) {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return { date: "", time: "" };
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(value);
  const get = (type: string) => parts.find((part) => part.type === type)?.value || "";
  return {
    date: `${get("day")}-${get("month")}-${get("year")}`,
    time: `${get("hour")}:${get("minute")}:${get("second")}`,
  };
}

function optionalText(record: Document, keys: readonly string[]) {
  for (const key of keys) {
    const value = record[key];
    if (value !== null && value !== undefined && String(value).trim()) return String(value);
  }
  return "";
}

async function recordCount(db: Db, date: string) {
  return db.collection("rajasthani_mela_checkins").countDocuments(dateFilter(date));
}

export async function HEAD(req: NextRequest) {
  const date = requestedDate(req);
  if (!date) return NextResponse.json({ error: "Select a valid event date." }, { status: 400, headers: { "X-Report-Error": "Select a valid event date." } });
  try {
    const db = await getDatabase();
    await ensureScannerIndexes(db);
    const count = await recordCount(db, date);
    return new NextResponse(null, {
      headers: {
        "X-Database-Record-Count": String(count),
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("Daily scanning report count error:", error);
    return NextResponse.json({ error: "Could not verify the report record count." }, { status: 500, headers: { "X-Report-Error": "Could not verify the report record count." } });
  }
}

export async function GET(req: NextRequest) {
  const date = requestedDate(req);
  if (!date) return NextResponse.json({ error: "Select a valid event date." }, { status: 400 });

  try {
    const db = await getDatabase();
    await ensureScannerIndexes(db);
    const checkins = db.collection("rajasthani_mela_checkins");
    const expectedCount = await recordCount(db, date);
    const cursor = checkins.find(dateFilter(date)).sort({ checkin_time: 1 });
    const [displayYear, displayMonth, displayDay] = date.split("-");
    const filename = `daily-scanning-report-${displayDay}-${displayMonth}-${displayYear}.csv`;

    let exportedCount = 0;
    const stream = new ReadableStream({
      async start(controller) {
        try {
          controller.enqueue(new TextEncoder().encode("\uFEFF"));
          controller.enqueue(new TextEncoder().encode(`${csvRow(HEADERS)}\r\n`));
          for await (const record of cursor) {
            const regNum = String(record.regNum ?? "");
            const ticketId = optionalText(record, ["ticketId", "ticketID", "ticket_id"]) || regNum;
            const scannedAt = formatIndia(record.checkin_time);
            const location = String(record.location ?? "").toLowerCase();
            const scanType = location === "dinner" ? "Dinner" : location === "gate" ? "Gate" : String(record.location ?? "");
            const status = optionalText(record, ["status", "scanStatus", "scan_status"]) || "Scanned";
            const scanner = optionalText(record, ["scanner", "user", "scannerName", "scannedBy", "userName", "scanned_by"]);
            controller.enqueue(new TextEncoder().encode(`${csvRow([
              ticketId,
              record.name ?? "",
              regNum,
              record.category ?? "",
              scanType,
              scannedAt.date,
              scannedAt.time,
              status,
              scanner,
            ])}\r\n`));
            exportedCount += 1;
          }
          if (exportedCount !== expectedCount) {
            console.error(`Daily scanning report count mismatch for ${date}: database=${expectedCount}, exported=${exportedCount}`);
            controller.error(new Error("The database record count changed while generating the report."));
            return;
          }
          await cursor.close();
          controller.close();
        } catch (error) {
          try { await cursor.close(); } catch {}
          controller.error(error);
        }
      },
      cancel() {
        void cursor.close();
      },
    });

    return new NextResponse(stream, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
        "X-Database-Record-Count": String(expectedCount),
        "X-Exported-Record-Count": String(expectedCount),
      },
    });
  } catch (error) {
    console.error("Daily scanning report error:", error);
    return NextResponse.json({ error: "Could not generate the daily scanning report." }, { status: 500 });
  }
}
