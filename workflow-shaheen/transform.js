// ============================================================================
//  Odoo POS Orders (pos.order) .xlsx  ->  Shaheen upload .xlsx (25 columns)
//  Body of the n8n "Build Shaheen File" Code node. Runs once for all items.
//  Input  = rows from "Extract from File" (the raw Odoo POS export).
//  Output = one item with the generated .xlsx in binary field `data`,
//           plus a validation summary in json.
//  Requires the `exceljs` module (bundled in the Docker image,
//  allowed via NODE_FUNCTION_ALLOW_EXTERNAL=exceljs).
//
//  NOTE on this source export: it is an order-header report with 13 columns
//  (Order Ref, Invoice, Session, Date, Point of Sale, Receipt Number, Mobile,
//  Customer, Cashier, Total, Status, Audit Verified, Invoice Status). It has
//  no order lines, so SKUs, product names, city, country, basket subtotal,
//  discount, shipping, payment method, taxes, waybill, and address have no
//  source. Per spec, those output columns are written as the number 0 and
//  reported as unavailable. Nothing is invented.
// ============================================================================
const ExcelJS = require('exceljs');

// ── Shaheen output template: 25 columns, exact Arabic headers and order ──────
// Column V (index 22) header is intentionally blank.
const HEADERS = [
	'رقم الطلب', // A
	'حالة الطلب', // B
	'اسم العميل', // C
	'رقم الجوال', // D
	'المدينة', // E
	'الدولة', // F
	'SKUS', // G
	'مجموع السلة', // H
	'الخصم', // I
	'رابط تتبع الطلب', // J
	'تاريخ اصدار البوليصة', // K
	'تكلفة الشحن', // L
	'طريقة الدفع', // M
	'عمولة الدفع عند الاستلام', // N
	'الضريبة', // O
	'إجمالي الطلب', // P
	'تاريخ الطلب', // Q
	'شركة الشحن / الفرع', // R
	'رقم البوليصة', // S
	'عنوان العميل', // T
	'اسماء المنتجات مع SKU', // U
	'', // V — intentionally blank header
	'رقم مرجع الطلب', // W
	'تاريخ آخر تحديث للطلب', // X
	'موظف/ي الطلب', // Y
];

const ORDER_STATUS = 'قيد التنفيذ'; // B — constant
const MAPS_LINK = 'https://www.google.com/maps/search'; // V — constant value

// ── Source column headers (exact, with fallbacks) ────────────────────────────
const SRC = {
	orderRef: ['Order Ref', 'order_ref', 'Order Reference'],
	invoice: ['Invoice', 'invoice'],
	date: ['Date', 'date'],
	pos: ['Point of Sale', 'point_of_sale', 'POS'],
	receipt: ['Receipt Number', 'receipt_number'],
	mobile: ['Mobile', 'mobile', 'Phone'],
	customer: ['Customer', 'customer'],
	cashier: ['Cashier', 'cashier'],
	total: ['Total', 'total'],
};

// ── HELPERS ──────────────────────────────────────────────────────────────────
// Returns the raw cell value (not trimmed) for the first matching header, or
// undefined when the column is absent.
function raw(row, candidates) {
	for (const c of candidates) {
		if (Object.prototype.hasOwnProperty.call(row, c)) return row[c];
	}
	const keys = Object.keys(row);
	for (const c of candidates) {
		const k = keys.find((kk) => kk.trim().toLowerCase() === c.trim().toLowerCase());
		if (k !== undefined) return row[k];
	}
	return undefined;
}

// True when a value counts as "missing" per spec: undefined, null, empty
// string, or the literal token NIL (any case). Genuine 0 is NOT missing.
function isMissing(v) {
	if (v === undefined || v === null) return true;
	const s = String(v).trim();
	return s === '' || s.toLowerCase() === 'nil';
}

// Text value or the number 0 when missing. Preserves text exactly (phones,
// refs, SKUs) — no trimming of internal characters, only a value/empty check.
function textOrZero(v) {
	return isMissing(v) ? 0 : String(v);
}

// Numeric value or 0 when missing. Keeps negatives (refunds). Strips grouping
// commas and currency text but preserves the sign and decimals.
function numOrZero(v) {
	if (isMissing(v)) return 0;
	if (typeof v === 'number') return v;
	const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
	return Number.isNaN(n) ? 0 : n;
}

// Pad to 2 digits.
function p2(n) {
	return String(n).padStart(2, '0');
}

// Format a date value to "yyyy-mm-dd hh:mm" with NO timezone conversion, or 0
// when missing/invalid. Handles the three shapes n8n's Extract from File may
// hand us: a JS Date, an ISO/parseable string, or a bare Excel serial number.
function dateOrZero(v) {
	if (isMissing(v)) return 0;

	// Excel serial number (1900 date system). Extract from File can return the
	// raw serial when it does not detect the cell as a date. Serials for real
	// POS dates are large (> 59); treat a plain number in that range as a serial.
	if (typeof v === 'number' && v > 59) {
		// 25569 = days between 1899-12-30 (Excel epoch) and 1970-01-01, which
		// already accounts for Excel's fictional 1900 leap day for serials > 60.
		const ms = Math.round((v - 25569) * 86400 * 1000);
		return fmtUTC(new Date(ms));
	}

	if (v instanceof Date) {
		return Number.isNaN(v.getTime()) ? 0 : fmtUTC(v);
	}

	// String: ISO or "yyyy-mm-dd hh:mm:ss". Parse as-is; if it has no timezone
	// marker, treat the wall-clock parts literally (no shift).
	const s = String(v).trim();
	const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
	if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
	const dateOnly = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (dateOnly) return `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]} 00:00`;
	const d = new Date(s);
	return Number.isNaN(d.getTime()) ? 0 : fmtUTC(d);
}

// Read UTC fields so no local-timezone shift is applied.
function fmtUTC(d) {
	return (
		`${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ` +
		`${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`
	);
}

// ── READ INPUT ───────────────────────────────────────────────────────────────
const rows = $input.all().map((i) => i.json);

if (rows.length === 0) {
	throw new Error('No rows received. Is the "Extract from File" node connected before this one?');
}
// Require the one column every order must have.
const hasOrderRef = Object.keys(rows[0]).some((k) =>
	SRC.orderRef.some((c) => k.trim().toLowerCase() === c.trim().toLowerCase()),
);
if (!hasOrderRef) {
	throw new Error(
		'Could not find the "Order Ref" column. Available columns: ' + Object.keys(rows[0]).join(' | '),
	);
}

// ── TRANSFORM ────────────────────────────────────────────────────────────────
// This export is order-header only: one source row == one order, and there are
// no blank-Order-Ref product-continuation rows. We still defensively attach any
// blank-Order-Ref row to the preceding order so the row count equals the order
// count, exactly as the spec requires.
const orders = [];
let current = null;

for (const row of rows) {
	const orderRefRaw = raw(row, SRC.orderRef);
	const isContinuation = isMissing(orderRefRaw) && current !== null;

	if (isContinuation) {
		// No product columns exist in this export, so there is nothing to append.
		// Counting it against the current order keeps rows == orders.
		current._continuationRows += 1;
		continue;
	}

	current = {
		orderRef: textOrZero(orderRefRaw),
		customer: textOrZero(raw(row, SRC.customer)),
		mobile: textOrZero(raw(row, SRC.mobile)),
		total: numOrZero(raw(row, SRC.total)),
		date: dateOrZero(raw(row, SRC.date)),
		pos: textOrZero(raw(row, SRC.pos)),
		cashier: textOrZero(raw(row, SRC.cashier)),
		receipt: textOrZero(raw(row, SRC.receipt)),
		invoice: textOrZero(raw(row, SRC.invoice)),
		_continuationRows: 0,
	};
	orders.push(current);
}

// ── VALIDATION / REPORTING ───────────────────────────────────────────────────
const refCounts = {};
for (const o of orders) {
	const k = String(o.orderRef);
	refCounts[k] = (refCounts[k] || 0) + 1;
}
const repeatedOrderRefs = Object.entries(refCounts)
	.filter(([, n]) => n > 1)
	.map(([ref, n]) => ({ ref, count: n }));

const refunds = orders.filter((o) => typeof o.total === 'number' && o.total < 0).length;
const missingPhones = orders.filter((o) => o.mobile === 0).length;
// Addresses are column T and have no source column, so every order lacks one.
const missingAddresses = orders.length;

const report = {
	orderCount: orders.length,
	sourceRows: rows.length,
	refunds,
	repeatedOrderRefs,
	missingPhones,
	missingAddresses,
	unavailableColumns: [
		'E المدينة (city)',
		'F الدولة (country)',
		'G SKUS',
		'H مجموع السلة (basket subtotal excl. tax)',
		'I الخصم (discount amount)',
		'J رابط تتبع الطلب (tracking link)',
		'K تاريخ اصدار البوليصة (waybill date)',
		'L تكلفة الشحن (shipping)',
		'M طريقة الدفع (payment method)',
		'N عمولة الدفع عند الاستلام (COD fee)',
		'O الضريبة (taxes)',
		'S رقم البوليصة (waybill number)',
		'T عنوان العميل (address)',
		'U اسماء المنتجات مع SKU (product names + SKU)',
		'X تاريخ آخر تحديث للطلب (last updated)',
	],
	note:
		'Source export is an order-header report with no order lines; the columns ' +
		'listed in unavailableColumns have no source and are written as 0 per spec. ' +
		'No quantities, SKUs, taxes, or addresses were invented.',
};

// ── BUILD WORKBOOK ───────────────────────────────────────────────────────────
// Assign each cell value explicitly via getCell().value. ExcelJS's addRow([...])
// array form does not persist values inside n8n's Code-node sandbox.
function writeRow(ws, rowIdx, values) {
	const row = ws.getRow(rowIdx);
	for (let i = 0; i < values.length; i++) {
		const v = values[i];
		row.getCell(i + 1).value = v === undefined ? null : v;
	}
	return row;
}

const wb = new ExcelJS.Workbook();
const ws = wb.addWorksheet('Worksheet');

writeRow(ws, 1, HEADERS);

orders.forEach((o, idx) => {
	writeRow(ws, idx + 2, [
		o.orderRef, // A
		ORDER_STATUS, // B
		o.customer, // C
		o.mobile, // D
		0, // E city — no source
		0, // F country — no source
		0, // G SKUS — no source
		0, // H basket subtotal excl. tax — no source
		0, // I discount amount — no source
		0, // J tracking link — no source
		0, // K waybill date — no source
		0, // L shipping — no source
		0, // M payment method — no source
		0, // N COD fee — no source
		0, // O taxes — no source
		o.total, // P total (keeps negatives)
		o.date, // Q order date
		o.pos, // R shipping company / branch
		0, // S waybill number — no source
		0, // T address — no source
		0, // U product names + SKU — no source
		MAPS_LINK, // V constant (blank header)
		o.orderRef, // W order ref (same as A)
		0, // X last updated — no source
		o.cashier, // Y cashier
	]);
});

// Force identifier-style columns to text so Excel does not reformat refs,
// phones, or receipt-derived values. A (1), D (4), W (23).
['1', '4', '23'].forEach((n) => {
	const col = ws.getColumn(Number(n));
	col.eachCell({ includeEmpty: false }, (cell, rowNumber) => {
		if (rowNumber === 1) return; // header stays as-is
		if (typeof cell.value === 'string') cell.numFmt = '@';
	});
});

for (let i = 1; i <= HEADERS.length; i++) ws.getColumn(i).width = 20;

// ── OUTPUT ───────────────────────────────────────────────────────────────────
// File name uses today's date: odoo-shaheene-YYYY-MM-DD.xlsx
const now = new Date();
const stamp = `${now.getUTCFullYear()}-${p2(now.getUTCMonth() + 1)}-${p2(now.getUTCDate())}`;
const fileName = `odoo-shaheene-${stamp}.xlsx`;

const buffer = await wb.xlsx.writeBuffer();
const binary = await this.helpers.prepareBinaryData(
	Buffer.from(buffer),
	fileName,
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
);

return [
	{
		json: { fileName, ...report },
		binary: { data: binary },
	},
];
