import { getDatabase } from "@/lib/mongodb";
import { dateForDay } from "@/lib/event-config";
import type { TicketRecord } from "@/lib/ticket-data";
import type { Filter } from "mongodb";

export const TICKET_COLLECTION = "rajasthani_mela_tickets";
export const COUNTER_SALE_EXTRA_SOURCE = "counter-sale-extra-allocations-2026";

type StoredTicket = TicketRecord & {
  regNumKey: string;
  qrValue: string;
  sourceWorkbook: string;
  seedRunId?: string;
};

function collection() {
  return getDatabase().then((db) => db.collection<StoredTicket>(TICKET_COLLECTION));
}

export async function ensureTicketIndexes() {
  const tickets = await collection();
  await Promise.all([
    tickets.createIndex({ regNumKey: 1 }, { unique: true, name: "ticket_reg_num_unique" }),
    tickets.createIndex({ category: 1, assignedDate: 1 }, { name: "ticket_category_date" }),
  ]);
}

export async function findTicketRecord(regNumKey: string) {
  const tickets = await collection();
  const record = await tickets.findOne(
    { regNumKey },
    { projection: { _id: 0, regNumKey: 0, qrValue: 0, sourceWorkbook: 0, seedRunId: 0 } },
  );
  return record ?? undefined;
}

export async function getExtraChokiTicketRecords() {
  const tickets = await collection();
  const records = await tickets
    .find(
      { category: "choki_dhani", regNumKey: /^CDEEXTRA\d{4}$/ },
      { projection: { _id: 0, regNumKey: 0, qrValue: 0, sourceWorkbook: 0, seedRunId: 0 } },
    )
    .toArray();
  return records.filter((record) => {
    const number = Number(record.regNumKey ?? String(record.regNum).slice("CDEEXTRA".length));
    return Number.isInteger(number) && number >= 1 && number <= 1020;
  });
}

export async function getAdditionalCounterSaleTicketRecords(day?: number): Promise<TicketRecord[]> {
  const tickets = await collection();
  const filter: Filter<StoredTicket> = {
    category: "counter_sale",
    sourceWorkbook: COUNTER_SALE_EXTRA_SOURCE,
    regNumKey: { $gte: "CSE0001", $lte: "CSE4600" },
  };
  if (day !== undefined) {
    const assignedDate = dateForDay(day);
    if (!assignedDate) throw new Error("A valid event day is required.");
    filter.assignedDate = assignedDate;
  }
  const stored = await tickets.find(filter, {
    projection: { _id: 0, regNumKey: 0, qrValue: 0, sourceWorkbook: 0, seedRunId: 0 },
  }).toArray();
  const seen = new Set<string>();
  return stored.map((record) => {
    const regNum = record.regNum.trim();
    const number = Number(regNum.slice(3));
    const expectedDate = number <= 2000 ? "2026-12-29" : "2026-12-31";
    if (
      !/^CSE\d{4}$/.test(regNum) ||
      number < 1 ||
      number > 4600 ||
      record.dateAssignment !== "event_once" ||
      record.assignedDate !== expectedDate
    ) {
      throw new Error(`Invalid stored Counter Sale extra allocation: ${regNum}.`);
    }
    const key = regNum.toUpperCase();
    if (seen.has(key)) throw new Error(`Duplicate stored Counter Sale extra allocation: ${key}.`);
    seen.add(key);
    return {
      regNum,
      name: record.name,
      category: record.category,
      subcategory: record.subcategory,
      printFormat: record.printFormat,
      dateAssignment: record.dateAssignment,
      assignedDate: record.assignedDate,
    };
  }).sort((a, b) => a.regNum.localeCompare(b.regNum));
}

export async function seedTicketRecords(records: TicketRecord[]) {
  if (!records.length) throw new Error("The Excel source did not contain any ticket records.");
  const tickets = await collection();
  await ensureTicketIndexes();
  const seedRunId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let inserted = 0;
  let updated = 0;

  for (let offset = 0; offset < records.length; offset += 500) {
    const batch = records.slice(offset, offset + 500);
    const operations = batch.map((record) => {
      const regNum = record.regNum.trim();
      const document: StoredTicket = {
        ...record,
        regNum,
        regNumKey: regNum.toUpperCase(),
        qrValue: regNum,
        sourceWorkbook: "data pool.xlsx",
        seedRunId,
      };
      const unset: Record<string, ""> = {};
      if (record.assignedDate) document.assignedDate = record.assignedDate;
      else {
        delete document.assignedDate;
        unset.assignedDate = "";
      }
      if (record.subcategory) document.subcategory = record.subcategory;
      else {
        delete document.subcategory;
        unset.subcategory = "";
      }
      return {
        updateOne: {
          filter: { regNumKey: document.regNumKey },
          update: {
            $set: document,
            ...(Object.keys(unset).length ? { $unset: unset } : {}),
          },
          upsert: true,
        },
      };
    });
    const result = await tickets.bulkWrite(operations, { ordered: false });
    inserted += result.upsertedCount;
    updated += result.modifiedCount;
  }

  const removed = await tickets.deleteMany({
    seedRunId: { $ne: seedRunId },
    sourceWorkbook: { $ne: COUNTER_SALE_EXTRA_SOURCE },
  });
  const total = await tickets.countDocuments();
  return { total, inserted, updated, removed: removed.deletedCount };
}
