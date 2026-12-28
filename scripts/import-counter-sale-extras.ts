import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { closeDatabase, getDatabase } from "@/lib/mongodb";
import {
  getTicketRecordsForCategory,
  type TicketRecord,
} from "@/lib/ticket-data";
import {
  COUNTER_SALE_EXTRA_SOURCE,
  ensureTicketIndexes,
  TICKET_COLLECTION,
} from "@/lib/ticket-store";
import { getTicketTemplates, qrPanelForDay } from "@/lib/ticket-templates";
import { generateTicketPdfFromArtwork } from "@/lib/ticket-pdf";

const OUTPUT = path.join(process.cwd(), "output", "tickets", "counter-sale");
const ALLOCATIONS = [
  {
    day: 6,
    date: "2026-12-29",
    label: "29th",
    first: 1,
    last: 2000,
    artwork: "29th counter sale.pdf",
    filename: "counter-sale-29th-extra-CSE0001-CSE2000.pdf",
  },
  {
    day: 8,
    date: "2026-12-31",
    label: "31st",
    first: 2001,
    last: 4600,
    artwork: "31st counter sale entry ticket,5000pc.pdf",
    filename: "counter-sale-31st-extra-CSE2001-CSE4600.pdf",
  },
] as const;

type StoredTicket = TicketRecord & {
  regNumKey: string;
  qrValue: string;
  sourceWorkbook: string;
};

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function idFor(number: number) {
  return `CSE${String(number).padStart(4, "0")}`;
}

function sha256(bytes: Uint8Array) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

async function pdfDimensions(file: string) {
  const pdf = await PDFDocument.load(await fs.readFile(file), { ignoreEncryption: true });
  assert(pdf.getPageCount() === 1, `Expected a one-page artwork template: ${path.basename(file)}`);
  const { width, height } = pdf.getPage(0).getSize();
  return { width, height };
}

async function writeUnique(file: string, bytes: Uint8Array) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  let target = file;
  let suffix = 1;
  while (true) {
    try {
      await fs.access(target);
      const extension = path.extname(file);
      target = `${file.slice(0, -extension.length)}-revision-${suffix++}${extension}`;
    } catch {
      break;
    }
  }
  await fs.writeFile(target, bytes, { flag: "wx" });
  return target;
}

function matchesAllocation(record: StoredTicket, id: string) {
  const number = Number(id.slice(3));
  const expectedDate = number <= 2000 ? "2026-12-29" : "2026-12-31";
  return (
    record.regNum === id &&
    record.regNumKey === id &&
    record.qrValue === id &&
    record.category === "counter_sale" &&
    record.dateAssignment === "event_once" &&
    record.assignedDate === expectedDate
  );
}

async function main() {
  const ids = ALLOCATIONS.flatMap(({ first, last }) =>
    Array.from({ length: last - first + 1 }, (_, index) => idFor(first + index)),
  );
  const sourceRecords = await getTicketRecordsForCategory("counter_sale");
  const sourceIds = new Set(sourceRecords.map((record) => record.regNum.toUpperCase()));
  const sourceOverlaps = ids.filter((id) => sourceIds.has(id));
  assert(sourceOverlaps.length === 0, `Requested IDs already occur in the source workbook: ${sourceOverlaps.slice(0, 10).join(", ")}`);
  assert(new Set(ids).size === 4600, "The requested allocation contains duplicate IDs.");

  const templates = await getTicketTemplates();
  const pdfInputs: Array<{
    allocation: (typeof ALLOCATIONS)[number];
    records: TicketRecord[];
    bytes: Uint8Array;
    artworkHash: string;
    dimensions: { width: number; height: number };
  }> = [];
  for (const allocation of ALLOCATIONS) {
    const template = templates.find((item) => item.day === allocation.day && item.kind === "counter_sale");
    assert(template?.file === allocation.artwork, `The ${allocation.label} Counter Sale template does not match the requested artwork.`);
    const artworkPath = path.join(process.cwd(), "public", allocation.artwork);
    const dimensions = await pdfDimensions(artworkPath);
    const records: TicketRecord[] = Array.from(
      { length: allocation.last - allocation.first + 1 },
      (_, index) => ({
        regNum: idFor(allocation.first + index),
        name: "Counter Sale",
        category: "counter_sale",
        printFormat: "qr_only",
        dateAssignment: "event_once",
        assignedDate: allocation.date,
      }),
    );
    const bytes = await generateTicketPdfFromArtwork(
      records,
      allocation.artwork,
      qrPanelForDay(allocation.day),
      { qrSize: 156, qrRasterWidth: 128, includeName: false },
    );
    const generatedPdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
    assert(generatedPdf.getPageCount() === records.length, `${allocation.label} output page count does not match its IDs.`);
    for (const page of generatedPdf.getPages()) {
      const size = page.getSize();
      assert(
        Math.abs(size.width - dimensions.width) < 0.01 && Math.abs(size.height - dimensions.height) < 0.01,
        `${allocation.label} output page dimensions differ from its artwork.`,
      );
    }
    pdfInputs.push({
      allocation,
      records,
      bytes,
      artworkHash: sha256(await fs.readFile(artworkPath)),
      dimensions,
    });
  }

  await ensureTicketIndexes();
  const db = await getDatabase();
  const tickets = db.collection<StoredTicket>(TICKET_COLLECTION);
  const existingDocs = await tickets.find(
    { $or: [{ regNumKey: { $in: ids } }, { regNum: { $in: ids } }] },
    { projection: { _id: 0, regNum: 1, regNumKey: 1, qrValue: 1, category: 1, dateAssignment: 1, assignedDate: 1, sourceWorkbook: 1 } },
  ).toArray();
  const existingById = new Map<string, StoredTicket[]>();
  for (const record of existingDocs) {
    const key = String(record.regNumKey || record.regNum || "").trim().toUpperCase();
    const matches = existingById.get(key) ?? [];
    matches.push(record);
    existingById.set(key, matches);
  }
  const existingDuplicateCount = Array.from(existingById.values()).reduce(
    (count, records) => count + Math.max(0, records.length - 1),
    0,
  );
  const alreadyExistingIds = new Set(existingById.keys());
  const conflictingExistingIds = new Set(
    Array.from(existingById, ([id, records]) =>
      records.length === 1 && matchesAllocation(records[0], id) ? undefined : id,
    ).filter((id): id is string => id !== undefined),
  );
  const missingIds = ids.filter((id) => !alreadyExistingIds.has(id));
  const documents: StoredTicket[] = missingIds.map((regNum) => ({
    regNum,
    regNumKey: regNum,
    qrValue: regNum,
    name: "Counter Sale",
    category: "counter_sale",
    printFormat: "qr_only",
    dateAssignment: "event_once",
    assignedDate: Number(regNum.slice(3)) <= 2000 ? "2026-12-29" : "2026-12-31",
    sourceWorkbook: COUNTER_SALE_EXTRA_SOURCE,
  }));
  const failedInsertIds = new Set<string>();
  const raceDuplicateIds = new Set<string>();
  for (let offset = 0; offset < documents.length; offset += 250) {
    const batch = documents.slice(offset, offset + 250);
    try {
      await tickets.insertMany(batch, { ordered: false });
    } catch (error) {
      const writeErrors = typeof error === "object" && error !== null && "writeErrors" in error
        ? (error as { writeErrors?: Array<{ index: number; code?: number }> }).writeErrors
        : undefined;
      if (!writeErrors) throw error;
      for (const writeError of writeErrors) {
        const attemptedId = batch[writeError.index]?.regNum;
        if (writeError.code === 11000) {
          if (attemptedId) raceDuplicateIds.add(attemptedId);
        } else if (attemptedId) {
          failedInsertIds.add(attemptedId);
        }
      }
    }
  }

  const finalDocs = await tickets.find(
    { $or: [{ regNumKey: { $in: ids } }, { regNum: { $in: ids } }] },
    { projection: { _id: 0, regNum: 1, regNumKey: 1, qrValue: 1, category: 1, dateAssignment: 1, assignedDate: 1, sourceWorkbook: 1 } },
  ).toArray();
  const finalById = new Map<string, StoredTicket[]>();
  for (const record of finalDocs) {
    const key = String(record.regNumKey || record.regNum || "").trim().toUpperCase();
    const matches = finalById.get(key) ?? [];
    matches.push(record);
    finalById.set(key, matches);
  }
  const verifiedIds = ids.filter((id) => {
    const matches = finalById.get(id);
    return matches?.length === 1 && matchesAllocation(matches[0], id);
  });
  const verifiedIdSet = new Set(verifiedIds);
  const failedIds = ids.filter((id) => !verifiedIdSet.has(id));
  const imported = verifiedIds.filter((id) =>
    finalById.get(id)?.[0].sourceWorkbook === COUNTER_SALE_EXTRA_SOURCE &&
    !existingById.has(id) &&
    !raceDuplicateIds.has(id),
  ).length;
  const alreadyExisting = ids.filter((id) => existingById.has(id) || raceDuplicateIds.has(id)).length;
  const duplicateCount = existingDuplicateCount + raceDuplicateIds.size;
  const failed = failedIds.length;
  const allocationReport = {
    requested: ids.length,
    imported,
    alreadyExisting,
    failed,
    duplicateCount,
    sourceWorkbookOverlaps: sourceOverlaps.length,
    verifiedInMongoDb: verifiedIds.length,
    conflictingExistingIds: Array.from(conflictingExistingIds),
    failedIds: failedIds.slice(0, 100),
    failedWriteIds: Array.from(failedInsertIds).slice(0, 100),
    qrPayloadInputs: pdfInputs.reduce((count, item) => count + item.records.length, 0),
    qrOnly: true,
    namesPrinted: false,
    allocations: pdfInputs.map(({ allocation, records, artworkHash, dimensions }) => ({
      date: allocation.date,
      ticketCount: records.length,
      firstTicketId: records[0].regNum,
      lastTicketId: records.at(-1)?.regNum,
      artwork: allocation.artwork,
      artworkSha256: artworkHash,
      dimensionsPt: dimensions,
      pages: records.length,
    })),
  };
  if (failed > 0) {
    const reportPath = await writeUnique(
      path.join(OUTPUT, "counter-sale-extra-allocation-report.json"),
      Buffer.from(`${JSON.stringify(allocationReport, null, 2)}\n`, "utf8"),
    );
    console.error(JSON.stringify(allocationReport, null, 2));
    throw new Error(`MongoDB verification failed for ${failed} requested Counter Sale IDs; report: ${reportPath}; no PDFs were written.`);
  }

  const zip = new JSZip();
  const outputs: Array<{ file: string; count: number }> = [];
  for (const { allocation, bytes, records } of pdfInputs) {
    const outputPath = await writeUnique(path.join(OUTPUT, allocation.filename), bytes);
    const relative = path.relative(process.cwd(), outputPath);
    zip.file(allocation.filename, bytes, { compression: "STORE" });
    outputs.push({ file: relative, count: records.length });
  }
  const zipBytes = await zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
  const zipTarget = await writeUnique(path.join(OUTPUT, "counter-sale-extra-allocations.zip"), zipBytes);
  const reportPath = await writeUnique(
    path.join(OUTPUT, "counter-sale-extra-allocation-report.json"),
    Buffer.from(`${JSON.stringify({ ...allocationReport, outputs, zip: path.relative(process.cwd(), zipTarget) }, null, 2)}\n`, "utf8"),
  );
  console.log(JSON.stringify({ ...allocationReport, outputs, zip: path.relative(process.cwd(), zipTarget) }, null, 2));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(closeDatabase);
