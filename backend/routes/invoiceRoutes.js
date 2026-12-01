const express = require('express');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const c = require('../controllers/invoiceController');

const router = express.Router();
router.use(requireAuth);
// Members can view invoices for their projects; generating/changing them is admin-only.
router.post('/preview', requireAdmin, c.preview);
router.post('/preview-pdf', requireAdmin, c.previewPdf);
router.post('/generate', requireAdmin, c.generate);
router.get('/', c.list);
router.get('/dunning', requireAdmin, c.dunningCheck);
router.get('/:id', c.get);
router.post('/:id/mark-paid', requireAdmin, c.markPaid);
router.delete('/:id', requireAdmin, c.remove);

module.exports = router;
