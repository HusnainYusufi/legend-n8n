// ============================================================================
//  "Dedup & Build" Code node (server-storage version).
//  Input (via Merge, append):
//    - today's item  : binary `Orders_PDF` + json.text[] (per-page text)
//    - previous items: json.text[] + json.fileName + json.nextSeries
//  PDF text is produced by the built-in "Extract from File" (PDF, Join Pages
//  off) OUTSIDE the sandbox. Page removal uses pdf-lib removePage(index).
//  Requires `pdf-lib` (NODE_FUNCTION_ALLOW_EXTERNAL=...,pdf-lib).
// ============================================================================
const { PDFDocument } = require('pdf-lib');

const helpers = this.helpers;

const FORM_NODE = 'On form submission';
const EMAIL_FIELD = 'Send To Email';
const TODAY_BINARY = 'Orders_PDF';

// Salla order number = a 9-digit id starting 30 (current) or 2 then 6/7/8/9
// (older). This is deliberately NOT a bare 9-digit match: the invoice also
// prints the store phone 920031540 (starts 92) on every page, and a bare
// \d{9} grabs that on all pages, making every order look like a duplicate.
const ORDER_ID_RE = /\b((?:30|2[6789])\d{7})\b/;

// ── Unpaid-order detection ───────────────────────────────────────────────────
// Salla invoice PDFs render Arabic as isolated, visually-reversed glyphs, so the
// normal Unicode label text never appears. These are the exact glyph runs n8n
// extracts for "طريقة الدفع" (payment method) and "تفاصيل الشحن" (the next
// section). An order's payment is empty when nothing but punctuation sits
// between the two.
const PAY_LABEL_GLYPHS = 'ﻊ ﻓ ﺪ ﻟ ا ﺔ ﻘ ﻳ ﺮ ﻃ'; // طريقة الدفع
const SHIP_LABEL_GLYPHS = 'ﻦ ﺤ ﺸ ﻟ ا ﻞ ﻴ ﺻ ﺎ ﻔ ﺗ'; // تفاصيل الشحن
const stripSpaces = (s) => String(s).replace(/\s+/g, '');
const PAY_LABEL = stripSpaces(PAY_LABEL_GLYPHS);
const SHIP_LABEL = stripSpaces(SHIP_LABEL_GLYPHS);

function isPaymentEmpty(pageText) {
	const n = stripSpaces(pageText);
	const pi = n.indexOf(PAY_LABEL);
	if (pi === -1) return false; // no payment label on this page -> can't judge
	const after = pi + PAY_LABEL.length;
	const si = n.indexOf(SHIP_LABEL, after);
	const slice = si > after ? n.slice(after, si) : n.slice(after, after + 40);
	const value = slice.replace(/[:：؛\s]/g, '');
	return value.length === 0;
}

// Group pages into orders for the unpaid check using a wider order-id pattern
// (any 9-digit run). The dedup grouping above keeps its own narrower pattern so
// dedup behaviour is unchanged; this one only decides which pages belong to an
// unpaid order.
function ordersFromPages9(pages) {
	const groups = [];
	let cur = null;
	pages.forEach((p, idx) => {
		const m = String(p).match(ORDER_ID_RE);
		const o = m ? m[1] : null;
		if (o) {
			cur = { order: o, pages: [idx] };
			groups.push(cur);
		} else if (cur) {
			cur.pages.push(idx);
		} else {
			cur = { order: 'UNKNOWN_' + idx, pages: [idx] };
			groups.push(cur);
		}
	});
	return groups;
}

function ordersFromPages(pages) {
	const groups = [];
	let cur = null;
	pages.forEach((p, idx) => {
		const m = String(p).match(ORDER_ID_RE);
		const o = m ? m[1] : null;
		if (o) {
			cur = { order: o, pages: [idx] };
			groups.push(cur);
		} else if (cur) {
			cur.pages.push(idx);
		} else {
			cur = { order: 'UNKNOWN_' + idx, pages: [idx] };
			groups.push(cur);
		}
	});
	return groups;
}

const items = $input.all();

// today's item = the only one carrying a PDF binary
let todayIdx = -1;
for (let i = 0; i < items.length; i++) {
	if (items[i].binary && items[i].binary[TODAY_BINARY]) {
		todayIdx = i;
		break;
	}
}
if (todayIdx === -1) throw new Error(`Could not find today's PDF (binary "${TODAY_BINARY}") in the input.`);
const todayItem = items[todayIdx];

// collect orders already seen in the previous files
const seen = new Map(); // order -> fileName
let nextSeries = null;
for (let i = 0; i < items.length; i++) {
	if (i === todayIdx) continue;
	const j = items[i].json || {};
	if (nextSeries === null && j.nextSeries) nextSeries = j.nextSeries;
	const pages = j.text;
	const fileName = j.fileName || `file_${i}`;
	if (!Array.isArray(pages)) continue;
	for (const g of ordersFromPages(pages)) {
		if (!String(g.order).startsWith('UNKNOWN_') && !seen.has(g.order)) seen.set(g.order, fileName);
	}
}
if (!nextSeries) nextSeries = 1124; // fallback if no previous files

// today's orders → duplicates vs keep
const todayGroups = ordersFromPages(todayItem.json.text || []);
const duplicates = [];
const removePages = [];
for (const g of todayGroups) {
	if (seen.has(g.order)) {
		duplicates.push({ order: g.order, foundIn: seen.get(g.order) });
		removePages.push(...g.pages);
	}
}

// rebuild without duplicate pages
const buf = await helpers.getBinaryDataBuffer(todayIdx, TODAY_BINARY);
const doc = await PDFDocument.load(buf);
removePages
	.slice()
	.sort((a, b) => b - a)
	.forEach((idx) => doc.removePage(idx));
const bytes = await doc.save();

const recipient = $(FORM_NODE).first().json[EMAIL_FIELD];
const fileName = `${nextSeries}.pdf`;
const binary = await helpers.prepareBinaryData(Buffer.from(bytes), fileName, 'application/pdf');

// ── Flag unpaid orders among the KEPT (non-duplicate) orders ─────────────────
// An order with no payment method on its invoice means payment is not done.
// Detect from the ORIGINAL page text and copy the ORIGINAL pages (indices here
// are from today's full PDF, before duplicate pages were removed above).
const todayPages = todayItem.json.text || [];
const unpaidOrders = [];
const unpaidPages = [];
for (const g of ordersFromPages9(todayPages)) {
	if (seen.has(g.order)) continue; // already sent in a previous file -> skip
	if (String(g.order).startsWith('UNKNOWN_')) continue;
	if (isPaymentEmpty(todayPages[g.pages[0]])) {
		unpaidOrders.push(g.order);
		unpaidPages.push(...g.pages);
	}
}

const out = {
	json: {
		fileName,
		nextSeries,
		recipient,
		totalOrdersToday: todayGroups.length,
		uniqueKept: todayGroups.length - duplicates.length,
		duplicatesRemoved: duplicates.length,
		comparedAgainstFiles: items.length - 1,
		duplicates,
		unpaidCount: unpaidOrders.length,
		unpaidOrders,
		hasUnpaid: unpaidOrders.length > 0,
	},
	binary: { data: binary },
};

// Always emit all three binaries so the Send Email node's attachment list
// (data,unpaid,clean) never references a missing field — n8n errors on a
// missing binary field rather than skipping it, even when there are no unpaid
// orders. copyPages([...]) fails inside the Code-node sandbox ("`indices` must
// be of type `Array`"), so every PDF below is built with removePage(index),
// the same way the dedup step strips pages.

// Second PDF: only the unpaid orders' pages. When there are none, a one-page
// placeholder so the attachment field still exists.
out.json.unpaidFileName = `${nextSeries}-unpaid.pdf`;
if (unpaidPages.length > 0) {
	const unpaidSet = new Set(unpaidPages);
	const unpaidDoc = await PDFDocument.load(buf);
	const total = unpaidDoc.getPageCount();
	const drop = [];
	for (let i = 0; i < total; i++) {
		if (!unpaidSet.has(i)) drop.push(i);
	}
	drop
		.slice()
		.sort((a, b) => b - a)
		.forEach((idx) => unpaidDoc.removePage(idx));
	const unpaidBytes = await unpaidDoc.save();
	out.binary.unpaid = await helpers.prepareBinaryData(
		Buffer.from(unpaidBytes),
		out.json.unpaidFileName,
		'application/pdf',
	);
} else {
	const emptyDoc = await PDFDocument.create();
	emptyDoc.addPage();
	const emptyBytes = await emptyDoc.save();
	out.binary.unpaid = await helpers.prepareBinaryData(
		Buffer.from(emptyBytes),
		out.json.unpaidFileName,
		'application/pdf',
	);
}

// Third PDF: the clean master = today's PDF without the duplicate pages AND
// without the unpaid pages. Build from a fresh copy of the original and remove
// both sets (removePages = duplicates, unpaidPages = unpaid); indices line up
// with the original document. With nothing to remove this equals the master.
out.json.cleanFileName = `${nextSeries}-clean.pdf`;
const cleanDoc = await PDFDocument.load(buf);
const dropClean = Array.from(new Set([...removePages, ...unpaidPages]));
dropClean
	.slice()
	.sort((a, b) => b - a)
	.forEach((idx) => cleanDoc.removePage(idx));
const cleanBytes = await cleanDoc.save();
out.binary.clean = await helpers.prepareBinaryData(
	Buffer.from(cleanBytes),
	out.json.cleanFileName,
	'application/pdf',
);

return [out];
