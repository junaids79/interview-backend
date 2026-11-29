const express = require('express');
const { isObjectIdOrHexString } = require('mongoose');
const Report = require('../models/Report');
const protect = require('../middleware/protect');

const router = express.Router();
const submissionIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, protect);

router.post('/', async (req, res) => {
  const userId = req.user._id;
  const { submissionId, sessionMode, question, transcript, scores, feedback, strengths, weaknesses, detailedAnalysis } =
    req.body ?? {};

  if (submissionId !== undefined && (typeof submissionId !== 'string' || !submissionIdPattern.test(submissionId))) {
    return res.status(400).json({ message: 'Invalid submission ID.' });
  }

  const report = {
    userId,
    submissionId,
    sessionMode,
    question,
    transcript,
    scores,
    feedback,
    strengths,
    weaknesses,
    detailedAnalysis,
  };

  try {
    if (submissionId) await Report.init();
    try {
      const saved = await Report.create(report);
      return res.status(201).json({ success: true, id: saved._id });
    } catch (err) {
      if (err.code !== 11000 || !submissionId) throw err;
      const existing = await Report.findOne({ userId, submissionId }).select('_id');
      if (!existing) throw err;
      return res.json({ success: true, id: existing._id });
    }
  } catch (err) {
    if (err.name === 'ValidationError') {
      return res.status(400).json({ message: 'Invalid report details.' });
    }

    console.error('Report save failed:', err.name);
    res.status(500).json({ message: 'Could not save the report.' });
  }
});

router.get('/', async (req, res) => {
  try {
    const reports = await Report.find({ userId: req.user._id })
      .select('sessionMode question scores.overall createdAt')
      .sort({ createdAt: -1 })
      .limit(50);
    res.json(reports);
  } catch (err) {
    console.error('Report list failed:', err.name);
    res.status(500).json({ message: 'Could not load reports.' });
  }
});

router.get('/:id', async (req, res) => {
  if (!isObjectIdOrHexString(req.params.id)) {
    return res.status(404).json({ message: 'Report not found.' });
  }

  try {
    const report = await Report.findOne({ _id: req.params.id, userId: req.user._id })
      .select('-userId -submissionId -__v');
    if (!report) return res.status(404).json({ message: 'Report not found.' });
    res.json(report);
  } catch (err) {
    console.error('Report lookup failed:', err.name);
    res.status(500).json({ message: 'Could not load the report.' });
  }
});

module.exports = router;
