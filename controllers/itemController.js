import mongoose from 'mongoose';
import Item, { GST_FIELDS, PRICE_FIELDS, SELL_BY_UNITS, SELL_BY_WARNING_DAYS } from '../models/itemModel.js';
import { Brand, Group, ProductName, cleanName, ensureLookup, nameKey } from '../models/lookupModels.js';
import { nextSequence } from '../models/counterModel.js';
import { MAX_ITEM_IMAGES, relativeUploadPath, removeUploads, uploadUrl } from '../config/uploads.js';

const CODE_RE = /^[A-Z0-9][A-Z0-9\-_/]{0,39}$/;
const DAY = 24 * 60 * 60 * 1000;
const LABELS = {
  mrp: 'MRP',
  discountPrice: 'Discount price',
  minSellingPrice: 'Minimum selling price',
  cost: 'Manufacture / purchase cost',
};
const REQUIRED_PRICES = new Set(['mrp', 'discountPrice']);

const bad = (message, status = 400) => Object.assign(new Error(message), { status, expose: true });
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const toNumber = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

const toDate = (v, label) => {
  if (!v) return undefined;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw bad(`${label} is not a valid date`);
  return d;
};

const money = (v, label, required) => {
  const n = toNumber(v);
  if (n === null) {
    if (required) throw bad(`${label} is required`);
    return undefined;
  }
  if (Number.isNaN(n) || n < 0) throw bad(`${label} must be a positive number`);
  return Math.round(n * 100) / 100;
};

export const sellByStatus = (item, now = Date.now()) => {
  if (!item.sellByDate || item.totalUnits <= 0) return null;
  const left = new Date(item.sellByDate).getTime() - now;
  if (left < 0) return 'expired';
  if (left <= SELL_BY_WARNING_DAYS * DAY) return 'soon';
  return 'ok';
};

// ---------- Validation ----------

// Turns the submitted form into clean item fields. Throws a 400 with a readable message.
function parseItemInput(data) {
  const code = String(data.code || '').trim().toUpperCase();
  if (!code) throw bad('Item code is required');
  if (!CODE_RE.test(code)) throw bad('Item code can only use letters, numbers, - _ / (up to 40 characters)');

  const names = {};
  for (const [field, label, required] of [
    ['group', 'Group', true],
    ['brand', 'Brand', false],
    ['productName', 'Product name', true],
  ]) {
    const value = cleanName(data[field]);
    if (!value && required) throw bad(`${label} is required`);
    if (value.length > 80) throw bad(`${label} is too long (80 characters max)`);
    names[field] = value;
  }

  const hasSizes = Boolean(data.hasSizes);
  let rawVariants = Array.isArray(data.variants) ? data.variants : [];
  if (!rawVariants.length) throw bad(hasSizes ? 'Add at least one size' : 'Enter the price details');
  if (!hasSizes) rawVariants = rawVariants.slice(0, 1);
  if (rawVariants.length > 100) throw bad('Too many sizes (100 max)');

  const sharedPrices = {};
  for (const f of PRICE_FIELDS) sharedPrices[f] = hasSizes ? Boolean(data.sharedPrices?.[f]) : true;

  const seenSizes = new Set();
  const variants = rawVariants.map((raw, i) => {
    // Shared prices always come from the first row so every size matches.
    const src = (f) => (sharedPrices[f] ? rawVariants[0][f] : raw[f]);
    const size = hasSizes ? cleanName(raw.size) : '';
    if (hasSizes) {
      if (!size) throw bad(`Size ${i + 1} needs a name or measurement`);
      if (size.length > 40) throw bad(`Size "${size.slice(0, 20)}…" is too long`);
      if (seenSizes.has(size.toLowerCase())) throw bad(`Size "${size}" is listed twice`);
      seenSizes.add(size.toLowerCase());
    }
    const where = hasSizes ? ` (size ${size})` : '';

    const units = toNumber(raw.units);
    if (units !== null && (!Number.isInteger(units) || units < 0)) throw bad(`Number of units${where} must be a whole number`);

    const v = { size, units: units ?? 0 };
    if (raw._id && mongoose.isValidObjectId(raw._id)) v._id = raw._id;
    for (const f of PRICE_FIELDS) v[f] = money(src(f), `${LABELS[f]}${sharedPrices[f] ? '' : where}`, REQUIRED_PRICES.has(f));

    if (v.discountPrice > v.mrp) throw bad(`Discount price${where} cannot be more than the MRP`);
    if (v.minSellingPrice !== undefined && v.minSellingPrice > v.discountPrice) {
      throw bad(`Minimum selling price${where} cannot be more than the discount price`);
    }
    return v;
  });

  const barcode = String(data.barcode || '').trim();
  if (barcode.length > 64) throw bad('Bar code number is too long');

  const gst = {};
  for (const f of GST_FIELDS) {
    const n = toNumber(data.gst?.[f]);
    if (Number.isNaN(n) || (n !== null && (n < 0 || n > 100))) throw bad(`${f.toUpperCase()} must be a percentage between 0 and 100`);
    gst[f] = n ?? 0;
  }

  const manufactureDate = toDate(data.manufactureDate, 'Date of manufacture / purchase');

  const mode = ['period', 'date'].includes(data.sellBy?.mode) ? data.sellBy.mode : 'none';
  const sellBy = { mode };
  if (mode === 'period') {
    const n = toNumber(data.sellBy.periodValue);
    if (!Number.isInteger(n) || n < 1 || n > 3650) throw bad('Maximum selling period must be a whole number');
    sellBy.periodValue = n;
    sellBy.periodUnit = SELL_BY_UNITS.includes(data.sellBy.periodUnit) ? data.sellBy.periodUnit : 'months';
  } else if (mode === 'date') {
    sellBy.date = toDate(data.sellBy.date, 'Sell-by date');
    if (!sellBy.date) throw bad('Pick the last date to sell this item');
    if (manufactureDate && sellBy.date < manufactureDate) throw bad('Sell-by date cannot be before the manufacture / purchase date');
  }

  return {
    code,
    names,
    hasSizes,
    variants,
    sharedPrices,
    barcode: barcode || undefined,
    gst,
    manufactureDate,
    sellBy,
    // Saved paths and "new:<n>" (n-th uploaded file), in display order.
    imageOrder: Array.isArray(data.imageOrder) ? data.imageOrder.map(String).slice(0, 50) : [],
  };
}

async function assertUnique({ code, barcode }, excludeId) {
  const notMe = excludeId ? { _id: { $ne: excludeId } } : {};
  if (await Item.exists({ code, ...notMe })) throw bad(`Item code ${code} is already used by another item`, 409);
  if (barcode && (await Item.exists({ barcode, ...notMe }))) throw bad(`Bar code ${barcode} is already used by another item`, 409);
}

// Creates any group / brand / product name that doesn't exist yet.
async function resolveNames(names) {
  const [group, brand, productName] = await Promise.all([
    ensureLookup(Group, names.group),
    ensureLookup(Brand, names.brand),
    ensureLookup(ProductName, names.productName),
  ]);
  return { group: group._id, brand: brand?._id, productName: productName._id };
}

// Final image list in the order the admin arranged it. Unknown paths are ignored.
function arrangeImages(order, existing, uploaded) {
  const out = [];
  for (const entry of order) {
    const m = /^new:(\d+)$/.exec(entry);
    const p = m ? uploaded[Number(m[1])] : existing.includes(entry) ? entry : null;
    if (p && !out.includes(p)) out.push(p);
  }
  for (const p of uploaded) if (!out.includes(p)) out.push(p);
  return out;
}

const readBody = (req) => {
  if (typeof req.body?.data !== 'string') return req.body || {};
  try {
    return JSON.parse(req.body.data);
  } catch {
    throw bad('Invalid form data');
  }
};

// ---------- Responses ----------

const POPULATE = [
  { path: 'group', select: 'name' },
  { path: 'brand', select: 'name' },
  { path: 'productName', select: 'name' },
];

const range = (values) => {
  const nums = values.filter((n) => typeof n === 'number');
  return nums.length ? { min: Math.min(...nums), max: Math.max(...nums) } : null;
};

const toRow = (item) => ({
  id: item._id,
  code: item.code,
  productName: item.productName?.name || '',
  brand: item.brand?.name || '',
  group: item.group?.name || '',
  image: item.images?.[0] ? uploadUrl(item.images[0]) : null,
  hasSizes: item.hasSizes,
  sizes: item.hasSizes ? item.variants.map((v) => ({ size: v.size, units: v.units })) : [],
  totalUnits: item.totalUnits,
  mrp: range(item.variants.map((v) => v.mrp)),
  price: range(item.variants.map((v) => v.discountPrice)),
  sellByDate: item.sellByDate || null,
  sellByStatus: sellByStatus(item),
  updatedAt: item.updatedAt,
});

const toDetail = (item) => ({
  ...toRow(item),
  variants: item.variants.map((v) => ({
    _id: v._id,
    size: v.size,
    units: v.units,
    mrp: v.mrp,
    discountPrice: v.discountPrice,
    minSellingPrice: v.minSellingPrice ?? null,
    cost: v.cost ?? null,
  })),
  sharedPrices: item.sharedPrices,
  barcode: item.barcode || '',
  gst: item.gst,
  images: item.images.map((path) => ({ path, url: uploadUrl(path) })),
  manufactureDate: item.manufactureDate || null,
  sellBy: item.sellBy,
  createdAt: item.createdAt,
});

const findItem = async (id) => {
  if (!mongoose.isValidObjectId(id)) throw bad('Item not found', 404);
  const item = await Item.findById(id);
  if (!item) throw bad('Item not found', 404);
  return item;
};

// ---------- Handlers ----------

// GET /api/admin/items?q=&filter=sellby|out&page=1
export const listItems = async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80);
  const page = Math.max(Number(req.query.page) || 1, 1);
  const limit = 25;
  const filter = {};

  if (q) {
    const rx = { $regex: escapeRegex(nameKey(q)) };
    const [groups, brands, products] = await Promise.all(
      [Group, Brand, ProductName].map((M) => M.find({ key: rx }).distinct('_id'))
    );
    const codeRx = { $regex: escapeRegex(q), $options: 'i' };
    filter.$or = [
      { code: codeRx },
      { barcode: codeRx },
      { group: { $in: groups } },
      { brand: { $in: brands } },
      { productName: { $in: products } },
    ];
  }
  if (req.query.filter === 'sellby') {
    filter.totalUnits = { $gt: 0 };
    filter.sellByDate = { $lte: new Date(Date.now() + SELL_BY_WARNING_DAYS * DAY) };
  } else if (req.query.filter === 'out') {
    filter.totalUnits = 0;
  }

  const sort = req.query.filter === 'sellby' ? { sellByDate: 1 } : { updatedAt: -1 };
  const [items, total] = await Promise.all([
    Item.find(filter).sort(sort).skip((page - 1) * limit).limit(limit).populate(POPULATE),
    Item.countDocuments(filter),
  ]);
  res.json({ items: items.map(toRow), total, page, pages: Math.max(Math.ceil(total / limit), 1) });
};

// GET /api/admin/items/:id
export const getItem = async (req, res) => {
  const item = await findItem(req.params.id);
  await item.populate(POPULATE);
  res.json({ item: toDetail(item) });
};

// GET /api/admin/items/next-code  → a fresh, unused item code
export const nextItemCode = async (req, res) => {
  for (let tries = 0; tries < 50; tries += 1) {
    const code = `TPK${String(await nextSequence('itemCode')).padStart(5, '0')}`;
    if (!(await Item.exists({ code }))) return res.json({ code });
  }
  throw bad('Could not generate a code, please type one', 500);
};

// GET /api/admin/items/check-code?code=X&exclude=<id>
export const checkItemCode = async (req, res) => {
  const code = String(req.query.code || '').trim().toUpperCase();
  if (!CODE_RE.test(code)) return res.json({ available: false, valid: false });
  const filter = { code };
  if (mongoose.isValidObjectId(req.query.exclude)) filter._id = { $ne: req.query.exclude };
  res.json({ available: !(await Item.exists(filter)), valid: true });
};

// POST /api/admin/items   multipart: data=<json>, images=<files>
export const createItem = async (req, res) => {
  const uploaded = (req.files || []).map(relativeUploadPath);
  try {
    const input = parseItemInput(readBody(req));
    await assertUnique(input);
    const refs = await resolveNames(input.names);
    const item = new Item({
      code: input.code,
      ...refs,
      hasSizes: input.hasSizes,
      variants: input.variants,
      sharedPrices: input.sharedPrices,
      barcode: input.barcode,
      gst: input.gst,
      images: arrangeImages(input.imageOrder, [], uploaded),
      manufactureDate: input.manufactureDate,
      sellBy: input.sellBy,
      createdBy: req.user._id,
      updatedBy: req.user._id,
    });
    await item.save();
    await item.populate(POPULATE);
    res.status(201).json({ item: toDetail(item) });
  } catch (err) {
    await removeUploads(uploaded);
    throw err;
  }
};

// PUT /api/admin/items/:id   multipart: data=<json incl. imageOrder>, images=<new files>
export const updateItem = async (req, res) => {
  const uploaded = (req.files || []).map(relativeUploadPath);
  try {
    const item = await findItem(req.params.id);
    const input = parseItemInput(readBody(req));
    await assertUnique(input, item._id);

    const images = arrangeImages(input.imageOrder, item.images, uploaded);
    const removed = item.images.filter((p) => !images.includes(p));
    if (images.length > MAX_ITEM_IMAGES) throw bad(`An item can have up to ${MAX_ITEM_IMAGES} images`);

    const refs = await resolveNames(input.names);
    item.set({
      code: input.code,
      ...refs,
      hasSizes: input.hasSizes,
      variants: input.variants,
      sharedPrices: input.sharedPrices,
      barcode: input.barcode,
      gst: input.gst,
      images,
      manufactureDate: input.manufactureDate,
      sellBy: input.sellBy,
      updatedBy: req.user._id,
    });
    if (!input.barcode) item.barcode = undefined;
    if (!input.manufactureDate) item.manufactureDate = undefined;
    await item.save();
    await removeUploads(removed);
    await item.populate(POPULATE);
    res.json({ item: toDetail(item) });
  } catch (err) {
    await removeUploads(uploaded);
    throw err;
  }
};

// DELETE /api/admin/items/:id
export const deleteItem = async (req, res) => {
  const item = await findItem(req.params.id);
  await item.deleteOne();
  await removeUploads(item.images);
  res.json({ ok: true });
};
