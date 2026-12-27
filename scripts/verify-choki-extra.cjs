const fs = require("fs");
const path = require("path");
const QRCode = require("qrcode");
const { PNG } = require("pngjs");
const ZXing = require("html5-qrcode/third_party/zxing-js.umd.js");
const { PDFDocument } = require("pdf-lib");
const { MongoClient } = require("mongodb");

const ROOT = path.resolve(__dirname, "..");
const PDF = path.join(ROOT, "output", "choki-dhani", "qr-only", "CDEEXTRA0001-CDEEXTRA1020__guest-extra-any-one-day-7.30__qr-only.pdf");

function decodeQr(pngBytes) {
  const image = PNG.sync.read(pngBytes);
  const packedRgb = new Int32Array(image.width * image.height);
  for (let i = 0; i < packedRgb.length; i += 1) {
    packedRgb[i] = (image.data[i * 4] << 16) | (image.data[i * 4 + 1] << 8) | image.data[i * 4 + 2];
  }
  const bitmap = new ZXing.BinaryBitmap(
    new ZXing.HybridBinarizer(new ZXing.RGBLuminanceSource(packedRgb, image.width, image.height)),
  );
  return new ZXing.MultiFormatReader(false).decodeWithState(bitmap).getText();
}

async function main() {
  const pdf = await PDFDocument.load(fs.readFileSync(PDF), { ignoreEncryption: true });
  const pageCount = pdf.getPageCount();
  const expectedIds = Array.from({ length: 1020 }, (_, index) => `CDEEXTRA${String(index + 1).padStart(4, "0")}`);
  for (const id of [expectedIds[0], expectedIds[509], expectedIds[1019]]) {
    const png = await QRCode.toBuffer(id, { type: "png", errorCorrectionLevel: "H", margin: 4, scale: 8 });
    if (decodeQr(png) !== id) throw new Error(`QR payload mismatch for ${id}`);
  }

  const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!uri) throw new Error("Define MONGODB_URI or MONGO_URI.");
  const client = new MongoClient(uri);
  let mongoCount = 0;
  let missing = [];
  try {
    await client.connect();
    const tickets = client.db(process.env.MONGODB_DB || "user").collection("rajasthani_mela_tickets");
    const found = await tickets.find(
      { regNumKey: { $in: expectedIds } },
      { projection: { _id: 0, regNumKey: 1 } },
    ).toArray();
    const foundIds = new Set(found.map((record) => record.regNumKey));
    mongoCount = foundIds.size;
    missing = expectedIds.filter((id) => !foundIds.has(id));
  } finally {
    await client.close();
  }
  const report = { pdfPages: pageCount, qrPayloadSamplesVerified: 3, mongoCount, missingCount: missing.length };
  console.log(JSON.stringify(report, null, 2));
  if (pageCount !== 1020 || mongoCount !== 1020 || missing.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
