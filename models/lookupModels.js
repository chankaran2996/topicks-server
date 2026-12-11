import mongoose from 'mongoose';

// Groups, brands and product names are shared pick-lists. Each name is unique
// regardless of case or extra spaces ("Silk  Saree" == "silk saree").
export const cleanName = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
export const nameKey = (value) => cleanName(value).toLowerCase();

const lookupModel = (modelName) => {
  const schema = new mongoose.Schema(
    {
      name: { type: String, required: true, trim: true, maxlength: 80 },
      key: { type: String, required: true, unique: true },
    },
    { timestamps: true }
  );
  return mongoose.model(modelName, schema);
};

export const Group = lookupModel('Group');
export const Brand = lookupModel('Brand');
export const ProductName = lookupModel('ProductName');

// URL segment → model, used by GET /api/admin/lookups/:kind
export const LOOKUPS = { groups: Group, brands: Brand, products: ProductName };

// Returns the existing entry with this name, or creates it.
export async function ensureLookup(Model, raw) {
  const name = cleanName(raw);
  if (!name) return null;
  const key = name.toLowerCase();
  try {
    return await Model.findOneAndUpdate({ key }, { $setOnInsert: { name, key } }, { upsert: true, new: true });
  } catch (err) {
    if (err.code === 11000) return Model.findOne({ key }); // created by a parallel request
    throw err;
  }
}
