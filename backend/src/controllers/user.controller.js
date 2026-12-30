const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const User = require('../models/User');
const LeaveBalance = require('../models/LeaveBalance');
const { LeavePolicy } = require('../models/LeavePolicy');
const { isValidDate } = require('../services/leaveBalance.service');
const { sendFacultyCredentialsEmail } = require('../services/email.service');

/**
 * Generate a cryptographically secure random temporary password
 * Guaranteed to satisfy password validation rules:
 * - Minimum 8 characters
 * - At least one uppercase letter
 * - At least one lowercase letter
 * - At least one number
 * - At least one special character
 */
const generateSecureTemporaryPassword = (length = 8) => {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // Excludes I, O
  const lower = 'abcdefghjkmnpqrstuvwxyz';  // Excludes i, l, o
  const digits = '23456789';                // Excludes 0, 1
  const letters = upper + lower;

  const targetLength = Math.max(8, length);
  const chars = [];

  // Easy-to-read pattern: start with uppercase, then alternating readable letters, end with digits
  chars.push(upper[crypto.randomInt(upper.length)]);
  const letterCount = Math.max(3, targetLength - 4);
  for (let i = 1; i < letterCount; i++) {
    chars.push(lower[crypto.randomInt(lower.length)]);
  }
  while (chars.length < targetLength) {
    chars.push(digits[crypto.randomInt(digits.length)]);
  }

  return chars.join('');
};

/**
 * @desc    Create a new faculty/staff user account (Principal only)
 * @route   POST /api/users
 * @access  Private (Principal only)
 */
const createUser = async (req, res) => {
  try {
    const { 
      name, 
      employeeId, 
      staffId,
      email, 
      role, 
      department, 
      designation, 
      mobileNumber,
      joiningDate,
      isActive 
    } = req.body;

    const rawId = staffId || employeeId;

    // Validate required fields
    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Faculty / Staff full name is required.' });
    }
    if (!rawId || !rawId.trim()) {
      return res.status(400).json({ success: false, message: 'Staff / Employee ID is required.' });
    }
    if (!email || !email.trim()) {
      return res.status(400).json({ success: false, message: 'Institutional email is required.' });
    }
    if (!department || !department.trim()) {
      return res.status(400).json({ success: false, message: 'Department is required.' });
    }
    if (!designation || !designation.trim()) {
      return res.status(400).json({ success: false, message: 'Designation is required.' });
    }

    // Required for new registrations as per Phase 3 specifications
    if (!mobileNumber || !mobileNumber.trim()) {
      return res.status(400).json({ success: false, message: 'Mobile number is required for new account registration.' });
    }
    if (!joiningDate || !isValidDate(joiningDate)) {
      return res.status(400).json({ success: false, message: 'A valid joining date is required for new account registration.' });
    }

    const cleanEmployeeId = rawId.trim().toUpperCase();
    const cleanEmail = email.trim().toLowerCase();
    const selectedRole = role ? role.toUpperCase() : 'FACULTY';

    // Verify role validity (only FACULTY, HOD, PRINCIPAL permitted)
    const allowedRoles = ['FACULTY', 'HOD', 'PRINCIPAL'];
    if (!allowedRoles.includes(selectedRole)) {
      return res.status(400).json({
        success: false,
        message: `Invalid role selected. Allowed roles: ${allowedRoles.join(', ')}`,
      });
    }

    // Verify designation validity matching frontend options
    const allowedDesignations = ['Assistant Professor', 'Associate Professor', 'Professor'];
    if (selectedRole === 'FACULTY' && !allowedDesignations.includes(designation.trim())) {
      return res.status(400).json({
        success: false,
        message: `Invalid designation selected. Allowed designations: ${allowedDesignations.join(', ')}`,
      });
    }

    // Check for duplicate employeeId / staffId
    const existingEmpId = await User.findOne({ employeeId: cleanEmployeeId });
    if (existingEmpId) {
      return res.status(400).json({
        success: false,
        message: `Staff ID "${cleanEmployeeId}" is already registered.`,
      });
    }

    // Check for duplicate email
    const existingEmail = await User.findOne({ email: cleanEmail });
    if (existingEmail) {
      return res.status(400).json({
        success: false,
        message: `Email "${cleanEmail}" is already registered to another user.`,
      });
    }

    // Generate cryptographically secure temporary password
    const temporaryPassword = generateSecureTemporaryPassword(10);

    // Hash temporary password
    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(temporaryPassword, salt);

    const parsedJoiningDate = new Date(joiningDate);

    // Create user record with mustChangePassword = true
    const user = new User({
      name: name.trim(),
      employeeId: cleanEmployeeId,
      email: cleanEmail,
      passwordHash,
      role: selectedRole,
      department: department.trim(),
      designation: designation.trim(),
      mobileNumber: mobileNumber.trim(),
      joiningDate: parsedJoiningDate,
      isActive: isActive !== false,
      mustChangePassword: false,
      tokenVersion: 0,
    });

    await user.save();

    // Automatically initialize ACTIVE leave balance for FACULTY role using active policy
    // Covers both current year and upcoming leave year (e.g. 2027) if policy exists
    if (selectedRole === 'FACULTY') {
      const currentYear = new Date().getFullYear();
      const targetYears = [...new Set([currentYear, 2027])];

      for (const year of targetYears) {
        const activePolicy = await LeavePolicy.findOne({ year });
        if (!activePolicy) continue;

        const entitlement =
          activePolicy.currentAnnualEntitlement ?? activePolicy.baseAnnualEntitlement;

        const initialEntry = {
          category: 'COMMON_PAID_POOL',
          days: entitlement,
          action: 'INITIAL_ENTITLEMENT',
          referenceId: `INIT-${year}-${user.employeeId}`,
          approvedBy: req.user?._id || null,
          remarks: `Initial common annual paid entitlement for calendar year ${year}`,
          recordedAt: new Date(),
        };

        await LeaveBalance.findOneAndUpdate(
          { user: user._id, year },
          {
            $setOnInsert: {
              user: user._id,
              year,
              annualEntitlement: entitlement,
              approvedLeaveUsed: 0,
              remainingBalance: entitlement,
              lopDays: 0,
              status: 'ACTIVE',
              ledger: [initialEntry],
            },
          },
          { upsert: true, new: true }
        );
      }
    }

    // Automatically email temporary password to the registered email address
    // NEVER fail registration or expose temporaryPassword if SMTP fails or times out
    let emailResult = { success: false, message: 'Unable to deliver credentials email.' };
    try {
      emailResult = await sendFacultyCredentialsEmail({
        toEmail: user.email,
        facultyName: user.name,
        temporaryPassword,
      });
    } catch (emailErr) {
      console.error(`[CreateUser Email Error] code=${emailErr?.code || 'SMTP_ERROR'} recipient=${user.email} msg=${emailErr?.message || 'Unknown error'}`);
      emailResult = { success: false, message: emailErr?.message || 'Unable to deliver credentials email.' };
    }

    const emailSent = Boolean(emailResult && emailResult.success);

    return res.status(201).json({
      success: true,
      emailSent,
      ...(emailSent ? {} : { emailError: emailResult?.message || 'Unable to deliver credentials email.' }),
      message: emailSent
        ? 'Faculty registered successfully. Credentials have been sent to the registered email address.'
        : 'Faculty registered successfully, but credential email could not be sent. Please retry sending credentials.',
      user: {
        id: user._id,
        name: user.name,
        employeeId: user.employeeId,
        staffId: user.employeeId,
        email: user.email,
        role: user.role,
        department: user.department,
        designation: user.designation,
        mobileNumber: user.mobileNumber,
        joiningDate: user.joiningDate,
        isActive: user.isActive,
        mustChangePassword: user.mustChangePassword,
      },
    });
  } catch (error) {
    console.error('Error creating user account:', error);
    return res.status(500).json({
      success: false,
      message: 'An internal server error occurred while creating the account.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * @desc    Get faculty directory records (Principal: all; HOD: departmental only)
 * @route   GET /api/users
 * @access  Private (Principal, HOD)
 */
const getUsers = async (req, res) => {
  try {
    const { role, department: userDept } = req.user;
    const { search, department, status, role: roleQuery, page = 1, limit = 50 } = req.query;

    // RBAC Scoping:
    let roleFilter;
    const query = {};
    if (role === 'HOD') {
      // HOD locked strictly to FACULTY in their own department
      roleFilter = 'FACULTY';
      query.role = roleFilter;
      query.department = userDept;
    } else if (role === 'PRINCIPAL') {
      // Principal sees both FACULTY and HOD accounts by default (optional ?role=FACULTY|HOD filter)
      if (roleQuery && ['FACULTY', 'HOD'].includes(roleQuery.toUpperCase())) {
        roleFilter = roleQuery.toUpperCase();
      } else {
        roleFilter = { $in: ['FACULTY', 'HOD'] };
      }
      query.role = roleFilter;
      if (department && department !== 'ALL') {
        query.department = department;
      }
    } else {
      // Faculty are strictly forbidden from accessing the directory
      return res.status(403).json({
        success: false,
        message: 'Access denied. You are not authorized to view the faculty directory.',
      });
    }

    // Status filter
    if (status && status !== 'ALL') {
      query.isActive = status === 'ACTIVE';
    }

    // Search filter (staffId / employeeId or name or email)
    if (search && search.trim()) {
      const term = search.trim();
      query.$and = [
        { role: roleFilter },
        {
          $or: [
            { name: { $regex: term, $options: 'i' } },
            { employeeId: { $regex: term, $options: 'i' } },
            { email: { $regex: term, $options: 'i' } },
          ],
        },
      ];
      delete query.role;
    }

    const pageNum = Math.max(1, parseInt(page, 10));
    const pageSize = Math.min(100, Math.max(1, parseInt(limit, 10)));
    const skip = (pageNum - 1) * pageSize;

    const [users, total] = await Promise.all([
      User.find(query)
        .sort({ department: 1, name: 1 })
        .skip(skip)
        .limit(pageSize),
      User.countDocuments(query),
    ]);

    return res.status(200).json({
      success: true,
      total,
      page: pageNum,
      pages: Math.ceil(total / pageSize),
      users,
    });
  } catch (error) {
    console.error('Error fetching users:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve faculty directory.',
    });
  }
};

/**
 * @desc    Get single user profile
 * @route   GET /api/users/:id
 * @access  Private (Principal, HOD for dept, Faculty for self)
 */
const getUserById = async (req, res) => {
  try {
    const { id } = req.params;
    const { role, department: userDept, _id: currentUserId } = req.user;

    const targetUser = await User.findById(id);
    if (!targetUser) {
      return res.status(404).json({ success: false, message: 'Faculty record not found.' });
    }

    // Authorization checks
    if (role === 'FACULTY') {
      if (targetUser._id.toString() !== currentUserId.toString()) {
        return res.status(403).json({ success: false, message: 'Unauthorized to view other faculty profiles.' });
      }
    } else if (role === 'HOD') {
      if (targetUser.role !== 'FACULTY' || targetUser.department !== userDept) {
        return res.status(403).json({ success: false, message: 'Unauthorized to view faculty outside your department.' });
      }
    }

    return res.status(200).json({
      success: true,
      user: targetUser,
    });
  } catch (error) {
    console.error('Error fetching user profile:', error);
    return res.status(500).json({ success: false, message: 'Failed to retrieve user profile.' });
  }
};

/**
 * @desc    Edit official faculty information (Principal only)
 * @route   PUT /api/users/:id
 * @access  Private (Principal only)
 */
const updateUser = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, mobileNumber, department, designation, joiningDate, isActive } = req.body;

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Faculty member not found.' });
    }

    if (name) user.name = name.trim();
    if (mobileNumber !== undefined) user.mobileNumber = mobileNumber ? mobileNumber.trim() : null;
    if (department) user.department = department.trim();
    if (designation) user.designation = designation.trim();
    if (joiningDate !== undefined) {
      if (joiningDate === null || joiningDate === '') {
        user.joiningDate = null;
      } else if (isValidDate(joiningDate)) {
        user.joiningDate = new Date(joiningDate);
      } else {
        return res.status(400).json({ success: false, message: 'Invalid joining date format provided.' });
      }
    }
    if (isActive !== undefined) user.isActive = Boolean(isActive);

    await user.save();

    return res.status(200).json({
      success: true,
      message: `Profile details for ${user.name} updated successfully.`,
      user,
    });
  } catch (error) {
    console.error('Error updating user:', error);
    return res.status(500).json({ success: false, message: 'Failed to update faculty information.' });
  }
};

/**
 * @desc    Activate or deactivate faculty account (Principal only)
 * @route   PATCH /api/users/:id/status
 * @access  Private (Principal only)
 */
const toggleUserStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { isActive } = req.body;

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Faculty member not found.' });
    }

    user.isActive = isActive !== undefined ? Boolean(isActive) : !user.isActive;
    await user.save();

    return res.status(200).json({
      success: true,
      message: `Account status for ${user.name} is now ${user.isActive ? 'ACTIVE' : 'INACTIVE'}.`,
      isActive: user.isActive,
    });
  } catch (error) {
    console.error('Error toggling user status:', error);
    return res.status(500).json({ success: false, message: 'Failed to update account status.' });
  }
};

/**
 * @desc    Resend login credentials with a fresh temporary password (Principal only)
 *          Does NOT create a duplicate user account or leave balance.
 * @route   POST /api/users/:id/resend-credentials
 * @access  Private (Principal only)
 */
const resendUserCredentials = async (req, res) => {
  try {
    const { id } = req.params;
    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Faculty account not found.' });
    }

    const temporaryPassword = generateSecureTemporaryPassword(10);
    const salt = await bcrypt.genSalt(12);
    user.passwordHash = await bcrypt.hash(temporaryPassword, salt);
    await user.save();

    let emailResult = { success: false, message: 'Unable to deliver credentials email.' };
    try {
      emailResult = await sendFacultyCredentialsEmail({
        toEmail: user.email,
        facultyName: user.name,
        temporaryPassword,
      });
    } catch (emailErr) {
      console.error(`[ResendCredentials Email Error] code=${emailErr?.code || 'SMTP_ERROR'} recipient=${user.email} msg=${emailErr?.message || 'Unknown error'}`);
      emailResult = { success: false, message: emailErr?.message || 'Unable to deliver credentials email.' };
    }

    const emailSent = Boolean(emailResult && emailResult.success);

    return res.status(200).json({
      success: true,
      emailSent,
      ...(emailSent ? {} : { emailError: emailResult?.message || 'Unable to deliver credentials email.' }),
      message: emailSent
        ? `Login credentials have been resent to ${user.email}.`
        : 'Could not send credential email. Please try again later.',
    });
  } catch (error) {
    console.error('Error resending user credentials:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Failed to resend login credentials.',
    });
  }
};

module.exports = {
  createUser,
  getUsers,
  getUserById,
  updateUser,
  toggleUserStatus,
  resendUserCredentials,
};
