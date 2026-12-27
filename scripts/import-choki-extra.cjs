const { MongoClient } = require("mongodb");

const COLLECTION = "rajasthani_mela_tickets";

async function main() {
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!uri) throw new Error("Define MONGODB_URI or MONGO_URI.");
  const dbName = process.env.MONGODB_DB || "user";
  const requested = Array.from({ length: 1020 }, (_, index) => `CDEEXTRA${String(index + 1).padStart(4, "0")}`);
  const uniqueRequested = new Set(requested);
  const duplicates = requested.length - uniqueRequested.size;
  const client = new MongoClient(uri);

  let imported = 0;
  let alreadyExisting = 0;
  let failed = 0;
  try {
    await client.connect();
    const tickets = client.db(dbName).collection(COLLECTION);
    await tickets.createIndex({ regNumKey: 1 }, { unique: true, name: "ticket_reg_num_unique" });

    const existingDocs = await tickets
      .find({ regNumKey: { $in: requested } }, { projection: { _id: 0, regNumKey: 1 } })
      .toArray();
    const existing = new Set(existingDocs.map((record) => record.regNumKey));
    alreadyExisting = existing.size;

    const missing = requested.filter((regNum) => !existing.has(regNum));
    const records = missing.map((regNum) => ({
      regNum,
      regNumKey: regNum,
      qrValue: regNum,
      name: "Choki Dhani Guest – Valid for Any One Day",
      category: "choki_dhani",
      subcategory: "Choki Dhani Guest – Valid for Any One Day",
      printFormat: "qr_only",
      dateAssignment: "two_locations",
      sourceWorkbook: "CDEEXTRA-1020-import",
    }));

    if (records.length) {
      try {
        const result = await tickets.insertMany(records, { ordered: false });
        imported = result.insertedCount;
      } catch (error) {
        const inserted = error.result?.insertedCount;
        if (Number.isInteger(inserted)) imported = inserted;
        failed = records.length - imported;
      }
    }
  } finally {
    await client.close();
  }

  const report = { requested: requested.length, uniqueRequested: uniqueRequested.size, imported, alreadyExisting, failed, duplicates };
  console.log(JSON.stringify(report, null, 2));
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
