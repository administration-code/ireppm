"use client";

// Turns the on-screen one-page sheet into a Letter-size PDF in the browser (same fonts and layout as
// the printed page), using pinned copies of html-to-image and pdf-lib loaded on demand.
const HTML_TO_IMAGE = "https://cdn.jsdelivr.net/npm/html-to-image@1.11.13/+esm";
const PDF_LIB = "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm";

export async function sheetToPdf(node) {
  const [{ toPng }, { PDFDocument }] = await Promise.all([
    import(/* webpackIgnore: true */ HTML_TO_IMAGE),
    import(/* webpackIgnore: true */ PDF_LIB),
  ]);
  if (document.fonts?.ready) await document.fonts.ready;
  const width = node.offsetWidth;
  const height = node.scrollHeight;
  const png = await toPng(node, { pixelRatio: 2, backgroundColor: "#ffffff", width, height, cacheBust: true });
  const pdf = await PDFDocument.create();
  pdf.setTitle("Rental Analysis");
  pdf.setAuthor("IRep Property Management");
  const page = pdf.addPage([612, 792]); // Letter
  const img = await pdf.embedPng(png);
  // Fit the sheet to the page width; shrink further if it's taller than one page.
  const scale = Math.min(612 / width, 792 / height);
  const w = width * scale;
  const h = height * scale;
  page.drawImage(img, { x: (612 - w) / 2, y: 792 - h, width: w, height: h });
  return new Blob([await pdf.save()], { type: "application/pdf" });
}
