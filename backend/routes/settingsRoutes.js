const express = require('express');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const c = require('../controllers/settingsController');

const router = express.Router();
router.use(requireAuth);
router.get('/connectors', c.getConnectors);
router.patch('/connectors', requireAdmin, c.updateConnectors);

module.exports = router;
