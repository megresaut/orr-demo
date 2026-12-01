const express = require('express');
const { requireAuth, requireAdmin, requireProjectAccess } = require('../middleware/auth');
const c = require('../controllers/projectController');

const router = express.Router();
router.use(requireAuth);
// Readable by admins and by members added to the project.
router.get('/', c.list);
router.get('/:id', requireProjectAccess('id'), c.get);
// Everything below changes project setup — org admin only.
router.post('/', requireAdmin, c.create);
router.patch('/:id', requireAdmin, c.update);
router.post('/:id/delete-mark', requireAdmin, c.markDeleted);
router.post('/:id/restore', requireAdmin, c.restore);
router.delete('/:id', requireAdmin, c.remove);
router.put('/:id/rates', requireAdmin, c.replaceRates);
router.post('/:id/tasks', requireAdmin, c.addTask);
router.post('/:id/rates', requireAdmin, c.addRate);
router.delete('/:id/rates/:rateId', requireAdmin, c.removeRate);
router.get('/:id/members', requireAdmin, c.listMembers);
router.post('/:id/members', requireAdmin, c.addMember);
router.delete('/:id/members/:userId', requireAdmin, c.removeMember);

module.exports = router;
