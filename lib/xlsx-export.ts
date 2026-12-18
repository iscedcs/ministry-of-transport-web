import "server-only";

import ExcelJS from "exceljs";

/**
 * One way to hand a table to someone as an Excel file they can print or send.
 *
 * Every export in the platform goes through here so they all look the same: a
 * title and a "generated on" line, a bold header row that stays put while you
 * scroll and repeats on every printed page, filters on every column, and a
 * landscape page set to fit the width of the paper.
 */

export type CellKind = "text" | "naira" | "date" | "number";

export interface ExportColumn<Row> {
  header: string;
  /** Column width in characters. */
  width: number;
  kind?: CellKind;
  /**
   * The cell's value. For "naira" this is kobo (as the database holds it) and
   * is shown in naira; for "date" a Date.
   */
  value: (row: Row, index: number) => string | number | Date | null | undefined;
}

export interface ExportSheet<Row> {
  /** Name on the sheet tab (Excel caps it at 31 characters). */
  sheetName: string;
  title: string;
  /** Second line under the title, e.g. who it is for. */
  subtitle?: string;
  columns: ExportColumn<Row>[];
  rows: Row[];
  /** Said under the table when the file was cut short. */
  truncatedAt?: number;
}

const NAIRA_FORMAT = '"₦"#,##0.00';
const DATE_FORMAT = "dd mmm yyyy";
const DARK = "FF14532D";
const HEADER_FILL = "FFE8F1EA";

const lagosStamp = (d: Date) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);

/** yyyy-mm-dd in Lagos time, for file names. */
export function lagosDateStamp(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

export async function buildWorkbook<Row>(sheet: ExportSheet<Row>): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Anambra State Ministry of Transport";
  workbook.created = new Date();

  const ws = workbook.addWorksheet(sheet.sheetName.slice(0, 31), {
    views: [{ state: "frozen", ySplit: 4 }],
    pageSetup: {
      orientation: "landscape",
      paperSize: 9, // A4
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0, // as many pages tall as it takes
      margins: { left: 0.4, right: 0.4, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 },
    },
    headerFooter: {
      oddFooter: "&LAnambra State Ministry of Transport&CPage &P of &N&R&D",
    },
  });

  const lastCol = Math.max(1, sheet.columns.length);

  // Rows 1–2: title and what the file is. Row 3: breathing space. Row 4: headers.
  ws.mergeCells(1, 1, 1, lastCol);
  const title = ws.getCell(1, 1);
  title.value = sheet.title;
  title.font = { bold: true, size: 14, color: { argb: DARK } };
  ws.getRow(1).height = 24;

  ws.mergeCells(2, 1, 2, lastCol);
  const sub = ws.getCell(2, 1);
  const count = `${sheet.rows.length.toLocaleString("en-NG")} record${sheet.rows.length === 1 ? "" : "s"}`;
  sub.value = [sheet.subtitle, `Generated ${lagosStamp(new Date())}`, count]
    .filter(Boolean)
    .join("  ·  ");
  sub.font = { size: 10, color: { argb: "FF555555" } };

  const header = ws.getRow(4);
  sheet.columns.forEach((col, i) => {
    const cell = header.getCell(i + 1);
    cell.value = col.header;
    cell.font = { bold: true, color: { argb: DARK } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEADER_FILL } };
    cell.alignment = { vertical: "middle", wrapText: true };
    cell.border = { bottom: { style: "thin", color: { argb: DARK } } };
    ws.getColumn(i + 1).width = col.width;
  });
  header.height = 30;

  sheet.rows.forEach((row, r) => {
    const excelRow = ws.getRow(5 + r);
    sheet.columns.forEach((col, i) => {
      const cell = excelRow.getCell(i + 1);
      const raw = col.value(row, r);
      const kind = col.kind ?? "text";

      if (raw === null || raw === undefined || raw === "") {
        cell.value = null;
      } else if (kind === "naira" && typeof raw === "number") {
        cell.value = raw / 100;
        cell.numFmt = NAIRA_FORMAT;
        cell.alignment = { horizontal: "right", vertical: "top" };
        return;
      } else if (kind === "date" && raw instanceof Date) {
        cell.value = raw;
        cell.numFmt = DATE_FORMAT;
        cell.alignment = { horizontal: "left", vertical: "top" };
        return;
      } else if (kind === "number" && typeof raw === "number") {
        cell.value = raw;
        cell.alignment = { horizontal: "right", vertical: "top" };
        return;
      } else {
        // Always a string, never a formula: a park called "=1+1" stays text,
        // and a phone number keeps its leading zero.
        cell.value = String(raw);
        cell.numFmt = "@";
      }
      cell.alignment = { vertical: "top", wrapText: true };
    });
  });

  // Filters on every column, and the header row repeated on each printed page.
  if (sheet.rows.length > 0) {
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + sheet.rows.length, column: lastCol } };
  }
  ws.pageSetup.printTitlesRow = "4:4";

  if (sheet.truncatedAt) {
    const note = ws.getRow(6 + sheet.rows.length).getCell(1);
    note.value = `Only the first ${sheet.truncatedAt.toLocaleString("en-NG")} records are included. Narrow the search to export the rest.`;
    note.font = { italic: true, color: { argb: "FF9A3412" } };
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** An Excel download. `no-store`: the file holds personal details. */
export function xlsxResponse(file: Buffer, fileName: string): Response {
  return new Response(new Uint8Array(file), {
    status: 200,
    headers: {
      "Content-Type": XLSX_TYPE,
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Content-Length": String(file.byteLength),
      "Cache-Control": "no-store",
    },
  });
}
