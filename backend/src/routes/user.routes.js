const express = require('express');
const { 
  createUser, 
  getUsers, 
  getUserById, 
  updateUser, 
  toggleUserStatus,
  resendUserCredentials,
} = require('../controllers/user.controller');
const { protect, authorize } = require('../middleware/auth');

const router = express.Router();

// List faculty (Principal: all faculty; HOD: departmental faculty only; Faculty: blocked)
router.get('/', protect, authorize('PRINCIPAL', 'HOD'), getUsers);

// Get single faculty profile
router.get('/:id', protect, getUserById);

// Principal-only account creation
router.post('/', protect, authorize('PRINCIPAL'), createUser);

// Principal-only profile modification
router.put('/:id', protect, authorize('PRINCIPAL'), updateUser);

// Principal-only status toggle (activate/deactivate)
router.patch('/:id/status', protect, authorize('PRINCIPAL'), toggleUserStatus);

// Principal-only resend credentials (never creates a duplicate user or leave balance)
router.post('/:id/resend-credentials', protect, authorize('PRINCIPAL'), resendUserCredentials);

module.exports = router;
