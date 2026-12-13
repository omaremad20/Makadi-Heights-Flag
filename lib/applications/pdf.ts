import { PDFDocument, rgb, StandardFonts } from "pdf-lib";

import { MEMBERSHIP_TYPE_SHORT, PERIOD_LABELS } from "@/lib/applications/form-schema";
import { isMembershipType, isPeriod, membershipEndDate, type MembershipType, type Period } from "@/lib/applications/validation";
import { fetchQuote, formatEgp, type Quote } from "@/lib/memberships/quote";
import { quoteSummaryLines } from "@/lib/memberships/summary";

export interface GeneratedPdfResult {
  blob: Blob;
  url: string;
  filename: string;
}

export type ApplicationPdfPerson = {
  name?: string | null;
  /** Missing = same as the application (pack). */
  period?: string | null;
  membership_type?: string | null;
  start_date?: string | null;
};

export interface ApplicationPdfInput {
  full_name: string;
  unit_number: string;
  period?: string | null;
  membership_type?: string | null;
  user_type?: string | null;
  start_date?: string | null;
  additional_only?: boolean | null;
  partner_name?: string | null;
  additional_persons?: ApplicationPdfPerson[] | null;
  created_at?: string | null;
  submission_date?: string | null;
  status?: string | null;
}

const SHORT_DATE = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" });
function shortDay(day: string | null | undefined): string {
  return day ? SHORT_DATE.format(new Date(`${day}T00:00:00Z`)) : "";
}
function rangeLabel(start: string | null | undefined, period: string | null | undefined): string {
  if (!start || !isPeriod(period)) return "";
  return `${shortDay(start)} - ${shortDay(membershipEndDate(start, period))}`;
}

export interface ApplicationPdfOptions {
  includeDigitalSignatures?: boolean;
  approvedByName?: string | null;
  isExternalUserView?: boolean;
}

/**
 * Loads the official blank application template bytes.
 * Works seamlessly in client browser environment and during server execution.
 */
async function loadTemplateBytes(): Promise<Uint8Array> {
  if (typeof window !== "undefined") {
    const res = await fetch("/ClubHouse_Form_2026_Blank.pdf");
    if (!res.ok) {
      throw new Error(`Failed to load PDF template: HTTP ${res.status}`);
    }
    const buffer = await res.arrayBuffer();
    return new Uint8Array(buffer);
  } else {
    const fs = await import("fs/promises");
    const path = await import("path");
    const filePath = path.join(
      process.cwd(),
      "public",
      "ClubHouse_Form_2026_Blank.pdf",
    );
    const buffer = await fs.readFile(filePath);
    return new Uint8Array(buffer);
  }
}

/**
 * Generates the official completed application PDF by populating the template.
 * Strictly 1 single page layout with 3 visual rows in additional members table.
 * Coordinates come from docs/pdf-field-map.json.
 */
export async function generateApplicationPdf(
  values: ApplicationPdfInput,
  quote?: Quote | null,
  options?: ApplicationPdfOptions,
): Promise<GeneratedPdfResult> {
  const templateBytes = await loadTemplateBytes();
  const pdfDoc = await PDFDocument.load(templateBytes);

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontOblique = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);

  // We strictly modify page 0 and never add a 2nd page.
  const page = pdfDoc.getPage(0);
  const pageHeight = page.getHeight(); // 841.89 pt (Standard A4)

  // Color Palette
  const darkInk = rgb(0.06, 0.08, 0.12);
  const secondaryInk = rgb(0.32, 0.38, 0.46);
  const brandBlue = rgb(0.08, 0.22, 0.52);

  // Helper: Convert top-left coordinates (docs/pdf-field-map.json) to PDF bottom-left
  const getPdfBox = (field: { x: number; y: number; w: number; h: number }) => {
    return {
      x: field.x,
      y: pageHeight - field.y - field.h,
      w: field.w,
      h: field.h,
    };
  };

  // Helper: Draw text vertically centered inside a field box
  const drawInBox = (
    box: { x: number; y: number; w: number; h: number },
    text: string | null | undefined,
    size = 9.5,
    isBold = true,
    align: "left" | "center" | "right" = "left",
    color = darkInk,
    fontOverride?: typeof fontRegular,
  ) => {
    if (!text || text.trim() === "") return;
    const trimmed = text.trim();
    const activeFont = fontOverride || (isBold ? fontBold : fontRegular);

    // Auto-fit text if wider than box width (with 4pt margin)
    const maxW = box.w - 6;
    let actualSize = size;
    while (activeFont.widthOfTextAtSize(trimmed, actualSize) > maxW && actualSize > 6.5) {
      actualSize -= 0.4;
    }

    const textW = activeFont.widthOfTextAtSize(trimmed, actualSize);
    let posX = box.x + 3;
    if (align === "center") {
      posX = box.x + (box.w - textW) / 2;
    } else if (align === "right") {
      posX = box.x + box.w - textW - 3;
    }

    // Baseline calculation to vertically center text in box
    const posY = box.y + (box.h - actualSize) / 2 + 1.2;

    page.drawText(trimmed, {
      x: posX,
      y: posY,
      size: actualSize,
      font: activeFont,
      color,
    });
  };

  // Helper: Draw checkmark strictly inside checkbox box (15.6 x 15.6 pt)
  const drawCheckboxCheck = (field: { x: number; y: number; w: number; h: number }) => {
    const box = getPdfBox(field);
    page.drawLine({
      start: { x: box.x + 3.2, y: box.y + 7.5 },
      end: { x: box.x + 6.4, y: box.y + 3.8 },
      thickness: 1.8,
      color: brandBlue,
    });
    page.drawLine({
      start: { x: box.x + 6.4, y: box.y + 3.8 },
      end: { x: box.x + 12.6, y: box.y + 11.8 },
      thickness: 1.8,
      color: brandBlue,
    });
  };

  // People and their effective membership (missing keys = same as the pack)
  const packType = isMembershipType(values.membership_type) ? values.membership_type : null;
  const packPeriod = isPeriod(values.period) ? values.period : null;
  const partnerCount = values.partner_name && values.partner_name.trim() !== "" ? 1 : 0;
  const applicantsList = (values.additional_persons || [])
    .map((p) => {
      const period = (isPeriod(p.period) ? p.period : packPeriod) as Period | null;
      const type = (isMembershipType(p.membership_type) ? p.membership_type : packType) as MembershipType | null;
      return {
        name: (p.name || "").trim(),
        membership: [type ? MEMBERSHIP_TYPE_SHORT[type] : "", period ? PERIOD_LABELS[period] : ""].filter(Boolean).join(" · "),
        dates: rangeLabel(p.start_date || values.start_date, period),
      };
    })
    .filter((p) => p.name.length > 0);
  const totalHeadcount = 1 + partnerCount + applicantsList.length;

  // 1. Date of Application
  let dateStr = "";
  if (values.created_at) {
    try {
      dateStr = new Date(values.created_at).toISOString().slice(0, 10);
    } catch {
      dateStr = values.created_at.slice(0, 10);
    }
  } else if (values.submission_date) {
    dateStr = values.submission_date;
  } else {
    dateStr = new Date().toISOString().slice(0, 10);
  }
  const dateBox = getPdfBox({ x: 73.2, y: 142.6, w: 130.4, h: 25.5 });
  drawInBox(dateBox, dateStr, 10, true, "left");

  // Resolve pricing (database rules) when the caller has none
  let resolvedQuote = quote ?? null;
  if (!resolvedQuote && packType && packPeriod) {
    const result = await fetchQuote({
      membershipType: packType,
      period: packPeriod,
      hasPartner: partnerCount === 1,
      additional: (values.additional_persons || []).map((p) => ({
        period: isPeriod(p.period) ? p.period : "",
        membership_type: isMembershipType(p.membership_type) ? p.membership_type : "",
      })),
      additionalOnly: Boolean(values.additional_only),
    });
    if (result.ok) resolvedQuote = result.quote;
  }

  // 1. Notes (top right): headcount + pack dates, one line per priced group, total incl. VAT
  // Box: { x: 292, y: 142.6, w: 260.8, h: 31.2 }
  const metaBox = getPdfBox({ x: 292, y: 142.6, w: 260.8, h: 31.2 });
  const packDates = rangeLabel(values.start_date, packPeriod);
  const header = `${totalHeadcount} ${totalHeadcount === 1 ? "Person" : "Persons"}${packDates ? ` | ${packDates}` : ""}${values.additional_only ? " | Additional only" : ""}`;
  const summary = resolvedQuote ? quoteSummaryLines(resolvedQuote) : [];
  const totalLine = resolvedQuote ? `Total incl. ${Math.round(resolvedQuote.vat_rate * 100)}% VAT: ${formatEgp(resolvedQuote.total_price)}` : "";

  // Pack summary entries into as few rows as fit the box width, then size the font to the row count.
  const maxW = metaBox.w - 8;
  const packRows = (items: string[], size: number) => {
    const rows: string[] = [];
    for (const item of items) {
      const last = rows[rows.length - 1];
      if (last && fontRegular.widthOfTextAtSize(`${last}  |  ${item}`, size) <= maxW) rows[rows.length - 1] = `${last}  |  ${item}`;
      else rows.push(item);
    }
    return rows;
  };
  let noteSize = 7;
  let summaryRows = packRows(summary, noteSize);
  while (2 + summaryRows.length > Math.floor((metaBox.h - 3) / (noteSize * 1.12)) && noteSize > 4.6) {
    noteSize -= 0.3;
    summaryRows = packRows(summary, noteSize);
  }
  const noteRows: Array<{ text: string; bold: boolean; color: typeof darkInk }> = [
    { text: header, bold: true, color: brandBlue },
    ...summaryRows.map((text) => ({ text, bold: false, color: secondaryInk })),
    ...(totalLine ? [{ text: totalLine, bold: true, color: darkInk }] : []),
  ];
  const leading = noteSize * 1.12;
  noteRows.forEach((row, i) => {
    const font = row.bold ? fontBold : fontRegular;
    let size = noteSize;
    while (font.widthOfTextAtSize(row.text, size) > maxW && size > 4) size -= 0.2;
    page.drawText(row.text, {
      x: metaBox.x + 4,
      y: metaBox.y + metaBox.h - 2 - leading * (i + 1),
      size,
      font,
      color: row.color,
    });
  });

  // 2. User Type Checkboxes
  const normUserType = (values.user_type || "").toLowerCase().trim();
  if (
    normUserType.includes("owner") ||
    (normUserType.includes("resident") && !normUserType.includes("non"))
  ) {
    drawCheckboxCheck({ x: 138.6, y: 176.6, w: 15.6, h: 15.6 });
  } else if (
    normUserType.includes("tenant") ||
    normUserType.includes("visitor") ||
    normUserType.includes("vistior")
  ) {
    drawCheckboxCheck({ x: 223.8, y: 176.6, w: 15.6, h: 15.6 });
  } else if (
    normUserType.includes("non-makadi") ||
    normUserType.includes("non-resident") ||
    normUserType.includes("non_resident") ||
    normUserType.includes("non")
  ) {
    drawCheckboxCheck({ x: 341.7, y: 176.6, w: 15.6, h: 15.6 });
  }

  // 2. Membership Period Checkboxes
  const normPeriod = (values.period || "").toLowerCase().trim().replace(/_/g, "-");
  if (normPeriod === "1year" || normPeriod === "annual" || normPeriod === "year") {
    drawCheckboxCheck({ x: 142.8, y: 197.8, w: 15.6, h: 15.6 });
  } else if (normPeriod === "6months" || normPeriod === "6-months") {
    drawCheckboxCheck({ x: 204.3, y: 197.8, w: 15.6, h: 15.6 });
  } else if (normPeriod === "3months" || normPeriod === "3-months") {
    drawCheckboxCheck({ x: 276.3, y: 197.8, w: 15.6, h: 15.6 });
  } else if (normPeriod === "month" || normPeriod === "1month" || normPeriod === "1-month") {
    drawCheckboxCheck({ x: 348.2, y: 197.8, w: 15.6, h: 15.6 });
  } else if (normPeriod === "10-days" || normPeriod === "10days") {
    drawCheckboxCheck({ x: 415.9, y: 197.8, w: 15.6, h: 15.6 });
  } else if (normPeriod === "week" || normPeriod === "7-days" || normPeriod === "7days") {
    drawCheckboxCheck({ x: 481.4, y: 197.8, w: 15.6, h: 15.6 });
  }

  // 4. Personal Information
  drawInBox(getPdfBox({ x: 99.4, y: 222.5, w: 391.9, h: 17 }), values.full_name, 10, true);
  drawInBox(getPdfBox({ x: 111, y: 245.7, w: 389.3, h: 17 }), values.unit_number, 10, true);
  // Nationality, mobile and email are no longer collected (2026-12); their template boxes stay blank.

  // 5. Family Details (Partner)
  if (values.partner_name && values.partner_name.trim() !== "") {
    drawInBox(getPdfBox({ x: 155.1, y: 383.1, w: 340.3, h: 17 }), values.partner_name, 10, true);
  }

  // 3. "Additional Child/Adult" Table Logic (CRITICAL)
  // Strictly 3 visual rows in 1 single page! DO NOT expand to page 2.
  const TABLE_ROWS = [
    {
      index: getPdfBox({ x: 42.9, y: 514.1, w: 40.8, h: 25.5 }),
      name: getPdfBox({ x: 83.6, y: 514.1, w: 193.6, h: 25.5 }),
      relative: getPdfBox({ x: 277.2, y: 514.1, w: 137.6, h: 25.5 }),
      mobile: getPdfBox({ x: 414.8, y: 514.1, w: 137.6, h: 25.5 }),
    },
    {
      index: getPdfBox({ x: 42.9, y: 539.6, w: 40.8, h: 25.5 }),
      name: getPdfBox({ x: 83.6, y: 539.6, w: 193.6, h: 25.5 }),
      relative: getPdfBox({ x: 277.2, y: 539.6, w: 137.6, h: 25.5 }),
      mobile: getPdfBox({ x: 414.8, y: 539.6, w: 137.6, h: 25.5 }),
    },
    {
      index: getPdfBox({ x: 42.9, y: 565.1, w: 40.8, h: 25.5 }),
      name: getPdfBox({ x: 83.6, y: 565.1, w: 193.6, h: 25.5 }),
      relative: getPdfBox({ x: 277.2, y: 565.1, w: 137.6, h: 25.5 }),
      mobile: getPdfBox({ x: 414.8, y: 565.1, w: 137.6, h: 25.5 }),
    },
  ];

  if (applicantsList.length <= 3) {
    // Standard 1 person per row
    TABLE_ROWS.forEach((row, i) => {
      const person = applicantsList[i];
      if (person) {
        drawInBox(row.index, String(i + 1), 9, true, "center");
        drawInBox(row.name, person.name, 9, true, "left");
        // Template columns "Relative" / "Mobile" now carry the person's membership and dates.
        drawInBox(row.relative, person.membership || "—", 8.5, false, "left");
        drawInBox(row.mobile, person.dates || "—", 8, false, "left");
      }
    });
  } else {
    // More than 3 additional persons (up to 20):
    // Distribute into the 3 visual rows and concatenate names, memberships and
    // dates with dashes, in matching order.
    const buckets: Array<typeof applicantsList> = [[], [], []];
    applicantsList.forEach((person, idx) => {
      buckets[idx % 3].push(person);
    });

    TABLE_ROWS.forEach((row, r) => {
      const bucket = buckets[r];
      if (bucket.length > 0) {
        // Label row index, e.g. "1" or "1+"
        drawInBox(row.index, `${r + 1}`, 9, true, "center");

        // Column 1: Concatenated names with dashes
        const concatenatedNames = bucket.map((p) => p.name).join(" - ");
        // Scale font size slightly (7.5pt - 8pt)
        const nameFontSize = bucket.length > 3 ? 7.2 : 7.8;
        drawInBox(row.name, concatenatedNames, nameFontSize, true, "left");

        // Column 2: memberships in matching order
        const memberships = bucket.map((p) => p.membership || "—").join(" - ");
        drawInBox(row.relative, memberships, bucket.length > 3 ? 6.5 : 7, false, "left", secondaryInk);

        // Column 3: date ranges in matching order (deduplicated when everyone shares them)
        const ranges = [...new Set(bucket.map((p) => p.dates).filter(Boolean))].join(" - ");
        drawInBox(row.mobile, ranges || "—", 6.5, false, "left", secondaryInk);
      }
    });
  }

  // 7. Total Fees
  // Box: { x: 102.2, y: 602.3, w: 119.1, h: 18.4 }
  const feeBox = getPdfBox({ x: 102.2, y: 602.3, w: 119.1, h: 18.4 });
  if (resolvedQuote && resolvedQuote.total_price > 0) {
    const formattedFee = formatEgp(resolvedQuote.total_price);
    drawInBox(feeBox, formattedFee, 9.5, true, "center", brandBlue);
  } else {
    drawInBox(feeBox, "Upon Review", 9, true, "center", darkInk);
  }

  // 5. Signature & Community Approval Sections
  const sigBox = getPdfBox({ x: 42.5, y: 709.2, w: 510.2, h: 42.5 });
  const approvalBox = getPdfBox({ x: 198.4, y: 770.1, w: 198.4, h: 42.5 });

  const isExternal = options?.isExternalUserView ?? true;
  const isApproved = Boolean(options?.includeDigitalSignatures);

  // 1. Primary Applicant Signature Sign-off:
  // Rendered for all completed applications (guest flow, approved download, and unapproved download)
  if (values.full_name) {
    const sigText = `Digital Sign-off: ${values.full_name} (${dateStr})`;
    page.drawText(sigText, {
      x: sigBox.x + 8,
      y: sigBox.y + 12,
      size: 8.5,
      font: fontOblique,
      color: brandBlue,
    });
  }

  // 2. Community Approval Section:
  // Rendered ONLY for approved application downloads.
  // Unapproved application downloads and guest submissions strictly leave this section blank.
  if (!isExternal && isApproved && options?.approvedByName) {
    const approvalStaff = options.approvedByName.trim();
    const approvalText = `Approved: ${approvalStaff} [Verified]`;
    page.drawText(approvalText, {
      x: approvalBox.x + 4,
      y: approvalBox.y + 12,
      size: 8.5,
      font: fontBold,
      color: brandBlue,
    });
  }

  const pdfBytes = await pdfDoc.save();
  const blob = new Blob([pdfBytes as unknown as BlobPart], {
    type: "application/pdf",
  });

  const safeName = (values.full_name || "Application")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 32);
  const filename = `Makadi_Membership_Application_${safeName || "Form"}_2026.pdf`;
  const url = typeof window !== "undefined" ? URL.createObjectURL(blob) : "";

  return {
    blob,
    url,
    filename,
  };
}