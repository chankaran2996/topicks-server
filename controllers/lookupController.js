import { LOOKUPS, nameKey } from '../models/lookupModels.js';

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// GET /api/admin/lookups/:kind?q=sil   (kind: groups | brands | products)
// Returns matching names (prefix matches first) and whether the exact name exists.
export const searchLookups = async (req, res) => {
  const Model = LOOKUPS[req.params.kind];
  if (!Model) return res.status(404).json({ message: 'Unknown list' });

  const key = nameKey(req.query.q).slice(0, 80);
  const limit = Math.min(Number(req.query.limit) || 8, 20);
  const filter = key ? { key: { $regex: escapeRegex(key) } } : {};

  const [docs, exact] = await Promise.all([
    Model.find(filter).sort({ name: 1 }).limit(key ? 50 : limit).lean(),
    key ? Model.findOne({ key }).lean() : null,
  ]);
  const ranked = key
    ? docs.sort((a, b) => Number(b.key.startsWith(key)) - Number(a.key.startsWith(key)) || a.name.localeCompare(b.name))
    : docs;

  res.json({
    items: ranked.slice(0, limit).map((d) => ({ id: d._id, name: d.name })),
    exact: exact?.name || null,
  });
};
