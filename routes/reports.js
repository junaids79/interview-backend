const express = require('express');
const { isObjectIdOrHexString } = require('mongoose');
const Report = require('../models/Report');
const protect = require('../middleware/protect');
const { afterCursor, makePage, pageParams } = require('../services/pagination');

const router = express.Router();

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, protect);

router.get('/', async (req, res) => {
  const page = pageParams(req.query);
  if (!page) return res.status(400).json({ message: 'Invalid report pagination parameters.' });
  const reports = await Report.find({ userId: req.user._id, ...afterCursor(page, 'createdAt') })
    .select('sessionMode question scores.overall rubricFeedback.provider createdAt')
    .sort({ createdAt: -1, _id: -1 })
    .limit(page.size + 1)
    .lean();
  res.json(makePage(reports, page.size, 'createdAt'));
});

function legacyList(value) {
  if (Array.isArray(value)) return value;
  return typeof value === 'string' ? value.split(' · ').filter(Boolean) : [];
}

router.get('/:id', async (req, res) => {
  if (!isObjectIdOrHexString(req.params.id)) return res.status(404).json({ message: 'Report not found.' });
  const report = await Report.findOne({ _id: req.params.id, userId: req.user._id })
    .select('-userId -submissionId -questionKey -__v').lean();
  if (!report) return res.status(404).json({ message: 'Report not found.' });
  res.json({ ...report, strengths: legacyList(report.strengths), weaknesses: legacyList(report.weaknesses) });
});

module.exports = router;
