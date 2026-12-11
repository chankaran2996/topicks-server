import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import multer from 'multer';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Topicks/uploads — sits next to the client and server folders.
export const UPLOAD_ROOT = path.resolve(__dirname, '../../uploads');
const ITEM_DIR = 'items';

export const MAX_ITEM_IMAGES = 10;
const MAX_IMAGE_MB = 5;
const IMAGE_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/avif': '.avif' };

fs.mkdirSync(path.join(UPLOAD_ROOT, ITEM_DIR), { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, path.join(UPLOAD_ROOT, ITEM_DIR)),
  filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${IMAGE_TYPES[file.mimetype]}`),
});

export const itemImageUpload = multer({
  storage,
  limits: { fileSize: MAX_IMAGE_MB * 1024 * 1024, files: MAX_ITEM_IMAGES },
  fileFilter: (req, file, cb) => {
    if (IMAGE_TYPES[file.mimetype]) return cb(null, true);
    cb(Object.assign(new Error('Only JPG, PNG, WEBP, GIF or AVIF images can be uploaded'), { status: 400, expose: true }));
  },
}).array('images', MAX_ITEM_IMAGES);

// Stored image paths are relative to UPLOAD_ROOT, e.g. "items/123-abc.jpg".
export const relativeUploadPath = (file) => `${ITEM_DIR}/${file.filename}`;
export const uploadUrl = (rel) => `/uploads/${rel}`;

export async function removeUploads(relPaths) {
  await Promise.all(
    relPaths.map(async (rel) => {
      const abs = path.resolve(UPLOAD_ROOT, rel);
      if (!abs.startsWith(UPLOAD_ROOT + path.sep)) return; // never leave the uploads folder
      try {
        await fs.promises.unlink(abs);
      } catch (err) {
        if (err.code !== 'ENOENT') console.error('Could not delete upload', rel, err.message);
      }
    })
  );
}
