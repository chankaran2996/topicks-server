import crypto from 'crypto';
import mongoose from 'mongoose';
import User from '../models/userModel.js';
import Item, { SELL_BY_WARNING_DAYS } from '../models/itemModel.js';
import { ROLES } from '../config/roles.js';
import { sendMail, mailConfigured } from '../config/mailer.js';
import { setPasswordInviteEmail } from '../utils/emailTemplates.js';
import { INVITE_TTL_HOURS, setPasswordLink } from './authController.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[0-9+\s-]{10,15}$/;

const toRow = (u) => ({
  id: u._id,
  name: u.name,
  email: u.email,
  phone: u.phone || '',
  role: u.role,
  isActive: u.isActive,
  hasPassword: u.hasPassword,
  lastLoginAt: u.lastLoginAt || null,
  createdAt: u.createdAt,
});

// Creates a set-password token, saves the user and emails the link.
// When email isn't configured the link is returned so the admin can share it by hand.
const issueInvite = async (user) => {
  const token = user.createPasswordToken(INVITE_TTL_HOURS * 60);
  await user.save();
  const link = setPasswordLink(token);
  let emailed = false;
  if (mailConfigured) {
    try {
      await sendMail({ to: user.email, ...setPasswordInviteEmail(user.name, link, INVITE_TTL_HOURS) });
      emailed = true;
    } catch (err) {
      console.error('Failed to send invite email:', err.message);
    }
  }
  return { emailed, link: emailed ? undefined : link, expiresInHours: INVITE_TTL_HOURS };
};

const findTarget = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(404).json({ message: 'User not found' });
    return null;
  }
  const user = await User.findById(req.params.id);
  if (!user) res.status(404).json({ message: 'User not found' });
  return user;
};

// GET /api/admin/overview
export const overview = async (req, res) => {
  const sellBySoon = { totalUnits: { $gt: 0 }, sellByDate: { $lte: new Date(Date.now() + SELL_BY_WARNING_DAYS * 864e5) } };
  const [total, active, pending, recent, items, sellByDue, sellByList] = await Promise.all([
    User.countDocuments({ role: ROLES.ADMIN }),
    User.countDocuments({ role: ROLES.ADMIN, isActive: true }),
    User.countDocuments({ role: ROLES.ADMIN, isActive: true, hasPassword: false }),
    User.find({ lastLoginAt: { $exists: true } }).sort({ lastLoginAt: -1 }).limit(5),
    Item.countDocuments(),
    Item.countDocuments(sellBySoon),
    Item.find(sellBySoon).sort({ sellByDate: 1 }).limit(5).populate('productName', 'name'),
  ]);
  res.json({
    message: `Welcome back, ${req.user.name}`,
    stats: { admins: total, active, pendingInvites: pending, items },
    recentLogins: recent.map(toRow),
    sellBy: {
      count: sellByDue,
      items: sellByList.map((i) => ({ id: i._id, code: i.code, name: i.productName?.name || '', units: i.totalUnits, sellByDate: i.sellByDate })),
    },
    mailConfigured,
  });
};

// GET /api/admin/users
export const listUsers = async (req, res) => {
  const users = await User.find().sort({ createdAt: -1 });
  res.json({ users: users.map(toRow) });
};

// POST /api/admin/users  { name, email, phone }
export const inviteUser = async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const email = String(req.body?.email || '').toLowerCase().trim();
  const phone = String(req.body?.phone || '').trim();
  if (!name) return res.status(400).json({ message: 'Name is required' });
  if (!EMAIL_RE.test(email)) return res.status(400).json({ message: 'Enter a valid email' });
  if (phone && !PHONE_RE.test(phone)) return res.status(400).json({ message: 'Enter a valid phone number' });
  if (await User.exists({ email })) return res.status(409).json({ message: 'An account with this email already exists' });

  const user = new User({
    name,
    email,
    phone: phone || undefined,
    role: ROLES.ADMIN,
    password: crypto.randomBytes(24).toString('hex'), // unusable until they set their own
    hasPassword: false,
  });
  const invite = await issueInvite(user);
  res.status(201).json({ user: toRow(user), invite });
};

// POST /api/admin/users/:id/invite  → new set-password link
export const resendInvite = async (req, res) => {
  const user = await findTarget(req, res);
  if (!user) return;
  if (!user.isActive) return res.status(400).json({ message: 'Activate this account first' });
  const invite = await issueInvite(user);
  res.json({ user: toRow(user), invite });
};

// PATCH /api/admin/users/:id  { isActive }
export const updateUser = async (req, res) => {
  const user = await findTarget(req, res);
  if (!user) return;
  if (typeof req.body?.isActive !== 'boolean') return res.status(400).json({ message: 'Nothing to update' });
  if (user._id.equals(req.user._id)) return res.status(400).json({ message: 'You cannot deactivate your own account' });
  user.isActive = req.body.isActive;
  await user.save();
  res.json({ user: toRow(user) });
};

// PATCH /api/admin/me  { name, phone }
export const updateMe = async (req, res) => {
  const { name, phone } = req.body || {};
  if (name !== undefined) {
    if (!String(name).trim()) return res.status(400).json({ message: 'Name cannot be empty' });
    req.user.name = String(name).trim();
  }
  if (phone !== undefined) {
    const p = String(phone).trim();
    if (p && !PHONE_RE.test(p)) return res.status(400).json({ message: 'Enter a valid phone number' });
    req.user.phone = p || undefined;
  }
  await req.user.save();
  res.json({ user: req.user.toSafeJSON() });
};
