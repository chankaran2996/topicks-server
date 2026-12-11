import { env } from './config/env.js';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { connectDB } from './config/db.js';
import { UPLOAD_ROOT } from './config/uploads.js';
import authRoutes from './routes/authRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import { startSellByAlerts } from './jobs/sellByAlerts.js';

const app = express();

app.use(cors({ origin: env.clientUrl }));
app.use(express.json({ limit: '1mb' }));

// Product images live in Topicks/uploads (next to client and server).
app.use('/uploads', express.static(UPLOAD_ROOT, { maxAge: '7d', index: false }));

app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);

app.use((req, res) => res.status(404).json({ message: 'Not found' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.expose) return res.status(err.status || 400).json({ message: err.message });
  if (err instanceof multer.MulterError) {
    const message =
      err.code === 'LIMIT_FILE_SIZE' ? 'Each image must be 5 MB or smaller'
      : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? 'Too many images (10 max)'
      : 'Upload failed';
    return res.status(400).json({ message });
  }
  if (err.code === 11000) return res.status(409).json({ message: 'That value is already used by another record' });
  if (err.name === 'ValidationError') return res.status(400).json({ message: Object.values(err.errors)[0]?.message || 'Invalid data' });
  console.error(err);
  res.status(500).json({ message: 'Something went wrong' });
});

connectDB()
  .then(() => {
    app.listen(env.port, () => console.log(`API running on http://localhost:${env.port}`));
    startSellByAlerts();
  })
  .catch((err) => {
    console.error('Failed to connect to MongoDB:', err.message);
    process.exit(1);
  });
