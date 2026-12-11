import Item, { SELL_BY_WARNING_DAYS } from '../models/itemModel.js';
import User from '../models/userModel.js';
import { ROLES } from '../config/roles.js';
import { env } from '../config/env.js';
import { sendMail } from '../config/mailer.js';
import { sellByAlertEmail } from '../utils/emailTemplates.js';

const DAY = 24 * 60 * 60 * 1000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

// Emails admins once per item when its sell-by date is within SELL_BY_WARNING_DAYS
// and stock is still left. The same items also show on the dashboard.
export async function sendSellByAlerts() {
  const due = await Item.find({
    totalUnits: { $gt: 0 },
    sellByDate: { $lte: new Date(Date.now() + SELL_BY_WARNING_DAYS * DAY) },
    sellByAlertSentAt: { $exists: false },
  })
    .sort({ sellByDate: 1 })
    .populate([{ path: 'productName', select: 'name' }, { path: 'brand', select: 'name' }]);
  if (!due.length) return 0;

  const admins = await User.find({ role: ROLES.ADMIN, isActive: true }).select('email');
  if (!admins.length) return 0;

  const rows = due.map((i) => ({
    code: i.code,
    name: [i.brand?.name, i.productName?.name].filter(Boolean).join(' · '),
    units: i.totalUnits,
    sellByDate: i.sellByDate,
  }));
  await sendMail({ to: admins.map((a) => a.email).join(','), ...sellByAlertEmail(rows, `${env.clientUrl}/admin/items?filter=sellby`) });
  await Item.updateMany({ _id: { $in: due.map((i) => i._id) } }, { $set: { sellByAlertSentAt: new Date() } });
  return due.length;
}

export function startSellByAlerts() {
  const run = () =>
    sendSellByAlerts()
      .then((n) => n && console.log(`Sell-by alert sent for ${n} item(s)`))
      .catch((err) => console.error('Sell-by alert failed:', err.message));
  run();
  setInterval(run, CHECK_EVERY_MS).unref();
}
