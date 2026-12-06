const { isObjectIdOrHexString } = require('mongoose');

function pageParams({ cursor, limit = '12' }) {
  if (typeof limit !== 'string' || !/^(?:[1-9]|[1-4]\d|50)$/.test(limit)) return null;
  const size = Number(limit);
  if (cursor === undefined) return { size };
  const [timestamp, id, extra] = typeof cursor === 'string' ? cursor.split('_') : [];
  const date = new Date(timestamp);
  if (extra !== undefined || !isObjectIdOrHexString(id) ||
      !Number.isFinite(date.getTime()) || date.toISOString() !== timestamp) return null;
  return { size, date, id };
}

function afterCursor({ date, id }, field) {
  if (!date) return {};
  return { $or: [{ [field]: { $lt: date } }, { [field]: date, _id: { $lt: id } }] };
}

function makePage(rows, size, field) {
  const items = rows.slice(0, size);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > size ? last[field].toISOString() + '_' + last._id : null };
}

module.exports = { afterCursor, makePage, pageParams };
