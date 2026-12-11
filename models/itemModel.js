import mongoose from 'mongoose';

const { Schema } = mongoose;

export const PRICE_FIELDS = ['mrp', 'discountPrice', 'minSellingPrice', 'cost'];
export const GST_FIELDS = ['cgst', 'sgst', 'cess', 'igst'];
export const SELL_BY_UNITS = ['days', 'months', 'years'];

// How long before the sell-by date admins get warned about unsold stock.
export const SELL_BY_WARNING_DAYS = 30;

// One row per size. Items without sizes have a single variant with size ''.
// Prices are always stored per variant (copied in when "same for all sizes"
// is ticked) so billing can read them without extra rules.
const variantSchema = new Schema({
  size: { type: String, trim: true, default: '' },
  units: { type: Number, min: 0, default: 0 },
  mrp: { type: Number, min: 0, required: true },
  discountPrice: { type: Number, min: 0, required: true },
  // Floor for future discount coupons — nothing enforces it yet.
  minSellingPrice: { type: Number, min: 0 },
  cost: { type: Number, min: 0 },
});

const percent = { type: Number, min: 0, max: 100, default: 0 };

const itemSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    group: { type: Schema.Types.ObjectId, ref: 'Group', required: true },
    brand: { type: Schema.Types.ObjectId, ref: 'Brand' },
    productName: { type: Schema.Types.ObjectId, ref: 'ProductName', required: true },

    hasSizes: { type: Boolean, default: false },
    variants: {
      type: [variantSchema],
      validate: { validator: (v) => v.length > 0, message: 'An item needs at least one size' },
    },
    // Which prices were entered once for every size (UI remembers the checkboxes).
    sharedPrices: {
      mrp: { type: Boolean, default: true },
      discountPrice: { type: Boolean, default: true },
      minSellingPrice: { type: Boolean, default: true },
      cost: { type: Boolean, default: true },
    },
    totalUnits: { type: Number, default: 0 },

    barcode: { type: String, trim: true },
    gst: { cgst: percent, sgst: percent, cess: percent, igst: percent },
    images: [{ type: String }], // paths relative to the uploads folder

    manufactureDate: { type: Date },
    sellBy: {
      mode: { type: String, enum: ['none', 'period', 'date'], default: 'none' },
      periodValue: { type: Number, min: 1 },
      periodUnit: { type: String, enum: SELL_BY_UNITS },
      date: { type: Date },
    },
    sellByDate: { type: Date }, // worked out from sellBy, see below
    sellByAlertSentAt: { type: Date },

    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

itemSchema.index(
  { barcode: 1 },
  { unique: true, partialFilterExpression: { barcode: { $type: 'string', $gt: '' } } }
);
itemSchema.index({ sellByDate: 1, totalUnits: 1 });

// A period counts from the manufacture/purchase date (or the day the item was added).
export function computeSellByDate({ sellBy, manufactureDate }, fallbackStart = new Date()) {
  if (!sellBy || sellBy.mode === 'none') return undefined;
  if (sellBy.mode === 'date') return sellBy.date || undefined;
  const n = sellBy.periodValue;
  if (!n) return undefined;
  const d = new Date(manufactureDate || fallbackStart);
  if (sellBy.periodUnit === 'days') d.setDate(d.getDate() + n);
  else if (sellBy.periodUnit === 'years') d.setFullYear(d.getFullYear() + n);
  else d.setMonth(d.getMonth() + n);
  return d;
}

itemSchema.pre('validate', function () {
  this.totalUnits = this.variants.reduce((sum, v) => sum + (v.units || 0), 0);
  const prev = this.sellByDate?.getTime();
  // _id's timestamp is fixed from creation, so re-saving never shifts the date.
  this.sellByDate = computeSellByDate(this, this._id.getTimestamp());
  // New date → warn again when it gets close.
  if (prev !== this.sellByDate?.getTime()) this.sellByAlertSentAt = undefined;
});

export default mongoose.model('Item', itemSchema);
