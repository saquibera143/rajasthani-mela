const fs = require("fs");
const path = require("path");
const QRCode = require("qrcode");
const { PDFDocument } = require("pdf-lib");

const ROOT = path.resolve(__dirname, "..");
const SOURCE = path.join(ROOT, "public", "Choki Dhani guest valid for any one day 7.30 (1).pdf");
const OUTPUT_DIR = path.join(ROOT, "output", "choki-dhani", "qr-only");
const OUTPUT = path.join(OUTPUT_DIR, "CDEEXTRA0001-CDEEXTRA1020__guest-extra-any-one-day-7.30__qr-only.pdf");
const QR_SIZE = 190;

async function main() {
  const sourceBytes = fs.readFileSync(SOURCE);
  const sourceDoc = await PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  if (sourceDoc.getPageCount() !== 1) throw new Error("The Choki extra source PDF must contain exactly one page.");
  const sourcePage = sourceDoc.getPage(0);
  const { width, height } = sourcePage.getSize();
  const box = { x: 387.0154 - 336.9677 / 2, y: height - (703.1056 + 230.0366 / 2), w: 336.9677, h: 230.0366 };
  if (box.x < 0 || box.y < 0 || box.x + box.w > width || box.y + box.h > height) {
    throw new Error("The configured QR box falls outside the source page.");
  }

  const out = await PDFDocument.create();
  const [template] = await out.embedPages([sourcePage]);
  for (let number = 1; number <= 1020; number += 1) {
    const id = `CDEEXTRA${String(number).padStart(4, "0")}`;
    const page = out.addPage([width, height]);
    page.drawPage(template, { x: 0, y: 0, width, height });
    const qrBytes = await QRCode.toBuffer(id, {
      type: "png",
      errorCorrectionLevel: "H",
      margin: 4,
      scale: 8,
    });
    const qr = await out.embedPng(qrBytes);
    page.drawImage(qr, {
      x: box.x + (box.w - QR_SIZE) / 2,
      y: box.y + (box.h - QR_SIZE) / 2,
      width: QR_SIZE,
      height: QR_SIZE,
    });
  }
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(OUTPUT, await out.save({ useObjectStreams: true, objectsPerTick: 100 }));
  const verify = await PDFDocument.load(fs.readFileSync(OUTPUT), { ignoreEncryption: true });
  if (verify.getPageCount() !== 1020) throw new Error(`Generated PDF page count mismatch: ${verify.getPageCount()}`);
  console.log(JSON.stringify({ output: path.relative(ROOT, OUTPUT), tickets: 1020, pages: verify.getPageCount() }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
