const mongoose = require('mongoose');
const LeaveApplication = require('../models/LeaveApplication');
const LeaveBalance = require('../models/LeaveBalance');
const Counter = require('../models/Counter');
const User = require('../models/User');
const { deductPaidLeave, recordLop } = require('./leaveBalance.service');
const emailService = require('./email.service');

const VALID_CATEGORIES = ['CASUAL', 'DUTY', 'COMMUTED', 'EARNED', 'COMPENSATORY'];
const ADJUSTMENT_ELIGIBLE_ROLES = ['FACULTY', 'HOD'];

const formatEmailDate = (dateInput) => {
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return 'N/A';
  return d.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

/**
 * Fetch active registered FACULTY and HOD users eligible for work adjustments
 * strictly within the authenticated applicant's own department (excluding self).
 */
const getAdjustmentFaculty = async (currentUser) => {
  const currentUserId = currentUser?._id || currentUser;
  const userDept = (currentUser?.department || '').trim();
  if (!userDept) {
    throw createError('Authenticated user department is missing. Cannot load substitute teachers.', 400);
  }
  return User.find({
    _id: { $ne: currentUserId },
    isActive: true,
    department: userDept,
    role: { $in: ADJUSTMENT_ELIGIBLE_ROLES },
  })
    .select('_id name employeeId department designation role')
    .sort({ department: 1, name: 1 });
};

/**
 * Sends one grouped adjustment notification email per unique assigned substitute.
 * Failures never throw or roll back the leave application.
 */
const notifyAdjustmentFaculty = async (application) => {
  const result = {
    totalRecipients: 0,
    sent: [],
    failed: [],
  };

  if (!application || !Array.isArray(application.workAdjustments) || application.workAdjustments.length === 0) {
    return result;
  }

  // Group adjustment rows by verified recipient user ObjectId (prevents duplicate emails)
  const grouped = new Map();
  for (const adj of application.workAdjustments) {
    if (!adj.adjustedWithUser) continue;
    const key = adj.adjustedWithUser.toString();
    if (!grouped.has(key)) {
      grouped.set(key, []);
    }
    grouped.get(key).push({
      date: formatEmailDate(adj.date),
      classDetails: adj.classDetails,
    });
  }

  result.totalRecipients = grouped.size;
  if (grouped.size === 0) return result;

  const recipientIds = [...grouped.keys()];
  const recipients = await User.find({ _id: { $in: recipientIds } }).select('_id name email');
  const recipientMap = new Map(recipients.map((u) => [u._id.toString(), u]));

  const formattedStart = formatEmailDate(application.startDate);
  const formattedEnd = formatEmailDate(application.endDate);

  for (const [userId, adjustments] of grouped.entries()) {
    const recipient = recipientMap.get(userId);
    if (!recipient || !recipient.email) {
      result.failed.push({
        userId,
        name: recipient?.name || 'Unknown',
        email: recipient?.email || null,
        count: adjustments.length,
        error: 'Recipient email address not found.',
      });
      continue;
    }

    try {
      const emailRes = await emailService.sendAdjustmentNotificationEmail({
        toEmail: recipient.email,
        recipientName: recipient.name,
        applicantName: application.applicantName,
        applicantEmployeeId: application.applicantStaffId,
        applicantDepartment: application.department,
        applicationId: application.applicationId,
        category: application.category,
        startDate: formattedStart,
        endDate: formattedEnd,
        adjustments,
      });

      if (emailRes && emailRes.success) {
        result.sent.push({
          userId,
          name: recipient.name,
          email: recipient.email,
          count: adjustments.length,
        });
      } else {
        result.failed.push({
          userId,
          name: recipient.name,
          email: recipient.email,
          count: adjustments.length,
          error: emailRes?.message || 'Unable to deliver email notification.',
        });
      }
    } catch (err) {
      result.failed.push({
        userId,
        name: recipient.name,
        email: recipient.email,
        count: adjustments.length,
        error: err.message || 'Unexpected error while sending email notification.',
      });
    }
  }

  return result;
};

/**
 * Creates an Error instance tagged with an HTTP statusCode (default 400).
 */
const createError = (message, statusCode = 400) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

/**
 * Normalizes a date input to institutional calendar date components (Asia/Kolkata).
 * Returns { year, month, day } as 1-based integers.
 */
const toKolkataCalendarDate = (dateInput) => {
  if (!dateInput) return null;
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return null;

  const formatter = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  });

  const parts = formatter.formatToParts(d);
  const map = {};
  for (const p of parts) map[p.type] = p.value;

  return {
    year: parseInt(map.year, 10),
    month: parseInt(map.month, 10),
    day: parseInt(map.day, 10),
  };
};

/**
 * Calculates inclusive calendar days between startDate and endDate in Asia/Kolkata timezone.
 * Returns normalized calendar details.
 */
const calculateCalendarDays = (startDate, endDate) => {
  const startCalendar = toKolkataCalendarDate(startDate);
  const endCalendar = toKolkataCalendarDate(endDate);

  if (!startCalendar || !endCalendar) {
    throw createError('Invalid start date or end date format', 400);
  }

  const startUtc = Date.UTC(startCalendar.year, startCalendar.month - 1, startCalendar.day);
  const endUtc = Date.UTC(endCalendar.year, endCalendar.month - 1, endCalendar.day);

  if (startUtc > endUtc) {
    throw createError('Start date cannot be after end date', 400);
  }

  const calendarDays = Math.round((endUtc - startUtc) / 86400000) + 1;

  return {
    calendarDays,
    startUtc,
    endUtc,
    startCalendar,
    endCalendar,
  };
};

/**
 * Generates an atomic application ID formatted as LA-YYYY-XXXX (e.g. LA-2026-0001).
 * Uses findOneAndUpdate with $inc on Counter collection.
 */
const generateApplicationId = async (year) => {
  const counterId = `leave_application_${year}`;

  const counter = await Counter.findOneAndUpdate(
    { _id: counterId },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );

  const formattedSeq = String(counter.seq).padStart(4, '0');
  return `LA-${year}-${formattedSeq}`;
};

/**
 * Submit a new leave application (Faculty).
 * Pre-checks solvency, validates whole integer days, checks Asia/Kolkata date span,
 * enforces exact work adjustment count, and assigns atomic ID with retry.
 * ZERO balance deduction at this stage.
 */
const createApplication = async ({
  applicantId,
  category,
  startDate,
  endDate,
  days,
  reason,
  classesToAdjust = 0,
  workAdjustments = [],
}) => {
  // 1. Verify Applicant (Faculty or HOD)
  const applicant = await User.findById(applicantId);
  if (!applicant || !['FACULTY', 'HOD'].includes(applicant.role)) {
    throw createError('Only faculty members and HODs are authorized to submit leave applications', 403);
  }
  if (!applicant.isActive) {
    throw createError('User account is deactivated. Cannot submit leave application', 400);
  }

  // 2. Validate category (LOP cannot be submitted manually)
  const normalizedCategory = typeof category === 'string' ? category.trim().toUpperCase() : '';
  if (normalizedCategory === 'LOP') {
    throw createError(
      'Loss of Pay (LOP) cannot be selected as a leave category. It is applied automatically only when your paid leave balance is exhausted.',
      400
    );
  }
  if (!normalizedCategory || !VALID_CATEGORIES.includes(normalizedCategory)) {
    throw createError(`Invalid leave category: '${category}'. Must be one of: ${VALID_CATEGORIES.join(', ')}.`, 400);
  }

  // 3. Validate days (strictly positive whole integer)
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1) {
    throw createError('Leave days must be a whole positive integer. Partial-day leave is not currently enabled.', 400);
  }

  // 4. Validate reason
  if (!reason || typeof reason !== 'string' || !reason.trim()) {
    throw createError('Reason for leave is mandatory', 400);
  }
  if (reason.trim().length > 500) {
    throw createError('Reason cannot exceed 500 characters', 400);
  }

  // 5. Timezone-safe date normalization and date span check (Asia/Kolkata)
  const { calendarDays, startCalendar, endCalendar } = calculateCalendarDays(startDate, endDate);
  const applicationYear = Math.max(startCalendar.year, 2027);

  if (startCalendar.year !== endCalendar.year) {
    throw createError('Leave application cannot span across multiple calendar years', 400);
  }

  if (days > calendarDays) {
    throw createError(
      `Entered leave days (${days}) cannot exceed total calendar days (${calendarDays}) between selected dates.`,
      400
    );
  }

  // 6. Work adjustments validation (Exact Count Rule + Registered Faculty Verification)
  const numClasses = typeof classesToAdjust === 'number' ? classesToAdjust : parseInt(classesToAdjust, 10) || 0;
  if (numClasses < 0) {
    throw createError('Classes to adjust cannot be negative', 400);
  }

  const verifiedWorkAdjustments = [];

  if (numClasses === 0) {
    if (Array.isArray(workAdjustments) && workAdjustments.length > 0) {
      throw createError('Work adjustments must be empty when classes to adjust is zero', 400);
    }
  } else {
    if (!Array.isArray(workAdjustments) || workAdjustments.length !== numClasses) {
      throw createError(
        `Number of adjustment entries (${workAdjustments ? workAdjustments.length : 0}) must exactly match classesToAdjust (${numClasses}).`,
        400
      );
    }

    // Batch-validate and resolve each substitute user from MongoDB
    const userCache = new Map();

    for (let i = 0; i < workAdjustments.length; i++) {
      const adj = workAdjustments[i];
      if (!adj.date || Number.isNaN(new Date(adj.date).getTime())) {
        throw createError(`Work adjustment entry ${i + 1} has an invalid date`, 400);
      }
      if (!adj.classDetails || typeof adj.classDetails !== 'string' || !adj.classDetails.trim()) {
        throw createError(`Work adjustment entry ${i + 1} is missing class details`, 400);
      }
      if (!adj.adjustedWithUser || !mongoose.isValidObjectId(adj.adjustedWithUser)) {
        throw createError(
          `Work adjustment entry ${i + 1} must select a registered FACULTY or HOD member from the list.`,
          400
        );
      }

      const targetId = adj.adjustedWithUser.toString();
      if (targetId === applicant._id.toString()) {
        throw createError(
          `Work adjustment entry ${i + 1}: You cannot assign a work adjustment to yourself.`,
          400
        );
      }

      let targetUser = userCache.get(targetId);
      if (!targetUser) {
        targetUser = await User.findById(targetId).select('_id name employeeId role isActive department');
        if (!targetUser) {
          throw createError(
            `Work adjustment entry ${i + 1}: Selected substitute faculty member is not registered in the system.`,
            400
          );
        }
        if (!targetUser.isActive) {
          throw createError(
            `Work adjustment entry ${i + 1}: Selected substitute (${targetUser.name}) is inactive and cannot be assigned.`,
            400
          );
        }
        if (!ADJUSTMENT_ELIGIBLE_ROLES.includes(targetUser.role)) {
          throw createError(
            `Work adjustment entry ${i + 1}: Selected substitute (${targetUser.name}) must have the FACULTY or HOD role.`,
            400
          );
        }
        const applicantDept = (applicant.department || '').trim();
        const targetDept = (targetUser.department || '').trim();
        if (!applicantDept || targetDept !== applicantDept) {
          throw createError(
            `Work adjustment entry ${i + 1}: Substitute teacher (${targetUser.name}) must belong to your department (${applicantDept}).`,
            403
          );
        }
        userCache.set(targetId, targetUser);
      }

      // Always store the verified User ID and canonical DB name (never trust client-supplied text)
      verifiedWorkAdjustments.push({
        date: new Date(adj.date),
        classDetails: adj.classDetails.trim(),
        adjustedWith: targetUser.name,
        adjustedWithUser: targetUser._id,
      });
    }
  }

  // 7. Balance Solvency & Status Verification
  const balance = await LeaveBalance.findOne({ user: applicant._id, year: applicationYear });
  if (!balance) {
    throw createError(
      `No leave balance record found for academic year ${applicationYear}. Please contact Principal for annual balance initialization.`,
      400
    );
  }

  if (balance.status === 'PENDING_POLICY_CONFIRMATION') {
    throw createError('Cannot apply for leave: balance is pending policy confirmation', 400);
  }

  if (balance.status !== 'ACTIVE') {
    throw createError(`Cannot apply for leave: balance status is ${balance.status}`, 400);
  }

  // ZERO paid deduction and ZERO LOP while pending (computed atomically on Principal approval)
  const paidDays = 0;
  const lopDays = 0;

  // HOD leave goes directly to Principal; Faculty goes to HOD first
  const isHod = applicant.role === 'HOD';
  const initialStatus = isHod ? 'PENDING_PRINCIPAL' : 'PENDING_HOD';

  // 8. Atomic Application ID generation with retry loop
  const MAX_RETRIES = 3;
  let savedApplication = null;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const applicationId = await generateApplicationId(applicationYear);

      const application = new LeaveApplication({
        applicationId,
        applicant: applicant._id,
        applicantName: applicant.name,
        applicantStaffId: applicant.employeeId,
        department: applicant.department,
        year: applicationYear,
        category,
        startDate: new Date(startDate),
        endDate: new Date(endDate),
        days,
        paidDays,
        lopDays,
        reason: reason.trim(),
        classesToAdjust: numClasses,
        workAdjustments: numClasses > 0 ? verifiedWorkAdjustments : [],
        status: initialStatus,
        balanceImpact: {
          impactType: 'NONE',
          isSettled: false,
          balanceId: balance._id,
          daysImpacted: 0,
          paidDaysDeducted: 0,
          lopDaysRecorded: 0,
          transactionAction: null,
          settledAt: null,
        },
      });

      savedApplication = await application.save();

      // Phase 5 Hook: Automatically resolve matching unapplied absences and cancel pending reminders
      try {
        const { resolveAbsencesForApplication } = require('./absence.service');
        await resolveAbsencesForApplication(savedApplication);
      } catch (hookErr) {
        console.error('[Phase 5 Hook Error] Failed to resolve unapplied absences:', hookErr);
      }

      break;
    } catch (err) {
      if (err.code === 11000 && err.keyPattern?.applicationId && attempt < MAX_RETRIES) {
        continue;
      }
      throw err;
    }
  }

  return savedApplication;
};

/**
 * HOD Review: Approve (forwards to Principal) or REJECT.
 * Enforces self-approval prevention, departmental scoping, and mandatory rejection remarks.
 * ZERO balance deduction at this stage.
 */
const hodReviewApplication = async (applicationId, { decision, remarks, hodUser }) => {
  if (!['RECOMMENDED', 'APPROVED', 'REJECTED'].includes(decision)) {
    throw createError(`Invalid HOD decision: '${decision}'. Must be APPROVED or REJECTED.`, 400);
  }

  const application = await LeaveApplication.findOne({
    $or: [{ _id: mongoose.isValidObjectId(applicationId) ? applicationId : null }, { applicationId }],
  });

  if (!application) {
    throw createError('Leave application not found', 404);
  }

  // Prevent HOD from reviewing their own application
  if (application.applicant.toString() === hodUser._id.toString()) {
    throw createError('HOD cannot review or approve their own leave application', 403);
  }

  // Enforce departmental scoping using both the application record and the applicant's live DB department
  const hodDept = (hodUser?.department || '').trim();
  const appDept = (application.department || '').trim();
  const applicantUser = await User.findById(application.applicant).select('department role');
  const applicantDept = applicantUser ? (applicantUser.department || '').trim() : appDept;

  if (!hodDept || appDept !== hodDept || applicantDept !== hodDept) {
    throw createError(`HOD can only review applications within their department (${hodDept})`, 403);
  }

  if (application.status !== 'PENDING_HOD') {
    throw createError(`Cannot review application: Current status is '${application.status}', expected 'PENDING_HOD'`, 400);
  }

  if (decision === 'REJECTED') {
    if (!remarks || typeof remarks !== 'string' || !remarks.trim()) {
      throw createError('Rejection remarks are mandatory', 400);
    }
    application.status = 'REJECTED_BY_HOD';
  } else {
    application.status = 'PENDING_PRINCIPAL';
  }

  application.hodDecision = {
    decision: decision === 'REJECTED' ? 'REJECTED' : 'APPROVED',
    decidedBy: hodUser._id,
    decidedByName: hodUser.name,
    decidedAt: new Date(),
    remarks: remarks ? remarks.trim() : '',
  };

  await application.save();
  return application;
};

/**
 * Principal Final Review: APPROVE or REJECT.
 * Executes inside an ACID MongoDB transaction passing session to deductPaidLeave / recordLop.
 * Includes idempotent pre-check and safe error handling on inconsistent states.
 */
const principalReviewApplication = async (applicationId, { decision, remarks, principalUser }) => {
  if (!['APPROVED', 'REJECTED'].includes(decision)) {
    throw createError(`Invalid Principal decision: '${decision}'. Must be APPROVED or REJECTED.`, 400);
  }

  const application = await LeaveApplication.findOne({
    $or: [{ _id: mongoose.isValidObjectId(applicationId) ? applicationId : null }, { applicationId }],
  });

  if (!application) {
    throw createError('Leave application not found', 404);
  }

  // Handle Rejection (Zero balance deduction)
  if (decision === 'REJECTED') {
    if (application.status !== 'PENDING_PRINCIPAL') {
      throw createError(`Cannot reject application in status '${application.status}'`, 400);
    }
    if (!remarks || typeof remarks !== 'string' || !remarks.trim()) {
      throw createError('Rejection remarks are mandatory', 400);
    }

    application.status = 'REJECTED_BY_PRINCIPAL';
    application.principalDecision = {
      decision: 'REJECTED',
      decidedBy: principalUser._id,
      decidedByName: principalUser.name,
      decidedAt: new Date(),
      remarks: remarks.trim(),
    };

    await application.save();
    return application;
  }

  // Decision === 'APPROVED'
  const balanceCheck = await LeaveBalance.findOne({
    user: application.applicant,
    year: application.year,
  });

  if (!balanceCheck) {
    throw createError('Leave balance record not found', 400);
  }

  // Idempotent & Inconsistent State Pre-check
  const expectedPaid = application.paidDays ?? (application.category !== 'LOP' ? application.days : 0);
  const expectedLop = application.lopDays ?? (application.category === 'LOP' ? application.days : 0);

  const existingPaidEntry = balanceCheck.ledger.find(
    (e) => e.referenceId === application.applicationId && e.action === 'APPROVED_LEAVE_DEDUCTION'
  );
  const existingLopEntry = balanceCheck.ledger.find(
    (e) => e.referenceId === application.applicationId && e.action === 'LOP_RECORDED'
  );

  // If application is already APPROVED
  if (application.status === 'APPROVED') {
    const paidMatch = expectedPaid === 0 || (existingPaidEntry && existingPaidEntry.days === expectedPaid);
    const lopMatch = expectedLop === 0 || (existingLopEntry && existingLopEntry.days === expectedLop);
    if (application.balanceImpact?.isSettled && paidMatch && lopMatch) {
      // Safe idempotent return
      return application;
    }
    throw createError(
      `Application ${application.applicationId} is marked APPROVED but ledger metadata is inconsistent.`,
      409
    );
  }

  // If application is unapproved but matching ledger entry already exists
  if ((expectedPaid > 0 && existingPaidEntry) || (expectedLop > 0 && existingLopEntry)) {
    throw createError(
      `Inconsistent state detected: Balance ledger contains a record for application ${application.applicationId}, ` +
      `but application status is '${application.status}'. Automatic approval blocked; explicit administrative reconciliation is required.`,
      409
    );
  }

  if (application.status !== 'PENDING_PRINCIPAL') {
    throw createError(`Cannot approve application in status '${application.status}'`, 400);
  }

  // Execute within ACID MongoDB Session Transaction
  const session = await mongoose.startSession();
  let approvedApplication = null;

  try {
    await session.withTransaction(async () => {
      // 1. Fetch application with session
      const appInSession = await LeaveApplication.findById(application._id).session(session);
      if (!appInSession) throw createError('Application not found', 404);
      if (appInSession.status !== 'PENDING_PRINCIPAL') {
        throw createError(`Cannot approve application in status '${appInSession.status}'`, 400);
      }
      if (appInSession.balanceImpact?.isSettled) {
        throw createError(
          `Cannot approve application ${appInSession.applicationId}: balance impact is already settled.`,
          409
        );
      }

      // 2. Fetch balance with session
      const balInSession = await LeaveBalance.findOne({
        user: appInSession.applicant,
        year: appInSession.year,
      }).session(session);

      if (!balInSession) throw createError('Leave balance record not found', 400);
      if (balInSession.status !== 'ACTIVE') {
        throw createError(`Cannot approve leave: balance status is ${balInSession.status}`, 400);
      }

      // Calculate paid and LOP split atomically from the live available balance at approval time
      const availableNow = Math.max(0, balInSession.remainingBalance);
      const paidToDeduct = Math.min(appInSession.days, availableNow);
      const lopToRecord = appInSession.days - paidToDeduct;
      appInSession.paidDays = paidToDeduct;
      appInSession.lopDays = lopToRecord;

      let impactType = 'NONE';
      let txAction = null;

      if (paidToDeduct > 0 && lopToRecord > 0) {
        impactType = 'SPLIT_DEDUCTION_LOP';
        txAction = 'SPLIT_DEDUCTION_LOP';

        await deductPaidLeave(
          balInSession._id,
          {
            category: appInSession.category !== 'LOP' ? appInSession.category : 'CASUAL',
            days: paidToDeduct,
            referenceId: appInSession.applicationId,
            approvedBy: principalUser._id,
            remarks: remarks && remarks.trim() ? remarks.trim() : `Leave approved by Principal (${paidToDeduct} paid, ${lopToRecord} LOP)`,
          },
          session
        );

        await recordLop(
          balInSession._id,
          {
            days: lopToRecord,
            referenceId: appInSession.applicationId,
            approvedBy: principalUser._id,
            remarks: remarks && remarks.trim() ? remarks.trim() : `Loss of Pay recorded on approval (${paidToDeduct} paid, ${lopToRecord} LOP)`,
          },
          session
        );
      } else if (paidToDeduct > 0) {
        impactType = 'PAID_DEDUCTION';
        txAction = 'APPROVED_LEAVE_DEDUCTION';

        await deductPaidLeave(
          balInSession._id,
          {
            category: appInSession.category,
            days: paidToDeduct,
            referenceId: appInSession.applicationId,
            approvedBy: principalUser._id,
            remarks: remarks && remarks.trim() ? remarks.trim() : `Leave approved by Principal`,
          },
          session
        );
      } else if (lopToRecord > 0) {
        impactType = 'LOP_RECORDED';
        txAction = 'LOP_RECORDED';

        await recordLop(
          balInSession._id,
          {
            days: lopToRecord,
            referenceId: appInSession.applicationId,
            approvedBy: principalUser._id,
            remarks: remarks && remarks.trim() ? remarks.trim() : `Loss of Pay approved by Principal`,
          },
          session
        );
      }

      appInSession.balanceImpact = {
        impactType,
        isSettled: true,
        balanceId: balInSession._id,
        daysImpacted: appInSession.days,
        paidDaysDeducted: paidToDeduct,
        lopDaysRecorded: lopToRecord,
        transactionAction: txAction,
        settledAt: new Date(),
      };

      // 4. Update application status to APPROVED
      appInSession.status = 'APPROVED';
      appInSession.principalDecision = {
        decision: 'APPROVED',
        decidedBy: principalUser._id,
        decidedByName: principalUser.name,
        decidedAt: new Date(),
        remarks: remarks ? remarks.trim() : '',
      };

      approvedApplication = await appInSession.save({ session });
    });
  } finally {
    await session.endSession();
  }

  return approvedApplication;
};

/**
 * Fetch applications for the authenticated faculty member.
 */
const getMyApplications = async (applicantId, { status, year, page = 1, limit = 10 }) => {
  const query = { applicant: applicantId };
  if (status && status !== 'ALL') {
    query.status = status;
  }
  if (year) {
    query.year = parseInt(year, 10);
  }

  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.max(1, parseInt(limit, 10) || 10);
  const skip = (p - 1) * l;

  const [applications, total] = await Promise.all([
    LeaveApplication.find(query).sort({ createdAt: -1 }).skip(skip).limit(l),
    LeaveApplication.countDocuments(query),
  ]);

  return { applications, total, page: p, totalPages: Math.ceil(total / l) };
};

/**
 * Fetch workload adjustments for the authenticated faculty member.
 */
const getMyAdjustments = async (applicantId, { year }) => {
  const query = { applicant: applicantId, classesToAdjust: { $gt: 0 } };
  if (year) query.year = parseInt(year, 10);

  const applications = await LeaveApplication.find(query)
    .select('applicationId category startDate endDate workAdjustments status createdAt')
    .sort({ createdAt: -1 });

  return applications;
};

/**
 * Fetch pending applications for HOD of a specific department.
 */
const getPendingHodApplications = async (department, { page = 1, limit = 10 }) => {
  const query = { department, status: 'PENDING_HOD' };
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.max(1, parseInt(limit, 10) || 10);
  const skip = (p - 1) * l;

  const [applications, total] = await Promise.all([
    LeaveApplication.find(query).sort({ createdAt: 1 }).skip(skip).limit(l),
    LeaveApplication.countDocuments(query),
  ]);

  return { applications, total, page: p, totalPages: Math.ceil(total / l) };
};

/**
 * Fetch all department applications for HOD.
 */
const getDepartmentApplications = async (department, { status, year, page = 1, limit = 10 }) => {
  const query = { department };
  if (status && status !== 'ALL') query.status = status;
  if (year) query.year = parseInt(year, 10);

  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.max(1, parseInt(limit, 10) || 10);
  const skip = (p - 1) * l;

  const [applications, total] = await Promise.all([
    LeaveApplication.find(query).sort({ createdAt: -1 }).skip(skip).limit(l),
    LeaveApplication.countDocuments(query),
  ]);

  return { applications, total, page: p, totalPages: Math.ceil(total / l) };
};

/**
 * Fetch pending applications for Principal.
 */
const getPendingPrincipalApplications = async ({ page = 1, limit = 10 }) => {
  const query = { status: 'PENDING_PRINCIPAL' };
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.max(1, parseInt(limit, 10) || 10);
  const skip = (p - 1) * l;

  const [applications, total] = await Promise.all([
    LeaveApplication.find(query).sort({ createdAt: 1 }).skip(skip).limit(l),
    LeaveApplication.countDocuments(query),
  ]);

  return { applications, total, page: p, totalPages: Math.ceil(total / l) };
};

/**
 * Fetch college-wide applications for Principal with filters.
 */
const getAllApplications = async ({ department, status, year, staffId, page = 1, limit = 10 }) => {
  const query = {};
  if (department && department !== 'ALL') query.department = department;
  if (status && status !== 'ALL') query.status = status;
  if (year) query.year = parseInt(year, 10);
  if (staffId && staffId.trim()) query.applicantStaffId = new RegExp(staffId.trim(), 'i');

  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.max(1, parseInt(limit, 10) || 10);
  const skip = (p - 1) * l;

  const [applications, total] = await Promise.all([
    LeaveApplication.find(query).sort({ createdAt: -1 }).skip(skip).limit(l),
    LeaveApplication.countDocuments(query),
  ]);

  return { applications, total, page: p, totalPages: Math.ceil(total / l) };
};

/**
 * Fetch single application by ID with role-based scoping.
 */
const getApplicationById = async (id, user) => {
  const application = await LeaveApplication.findOne({
    $or: [{ _id: mongoose.isValidObjectId(id) ? id : null }, { applicationId: id }],
  });

  if (!application) {
    throw createError('Leave application not found', 404);
  }

  // Scoping checks
  if (user.role === 'FACULTY') {
    if (application.applicant.toString() !== user._id.toString()) {
      throw createError('Unauthorized to view this leave application', 403);
    }
  } else if (user.role === 'HOD') {
    const hodDept = (user.department || '').trim();
    const appDept = (application.department || '').trim();
    const applicantUser = await User.findById(application.applicant).select('department');
    const applicantDept = applicantUser ? (applicantUser.department || '').trim() : appDept;
    if (
      application.applicant.toString() !== user._id.toString() &&
      (!hodDept || appDept !== hodDept || applicantDept !== hodDept)
    ) {
      throw createError(`HOD can only view applications from their department (${hodDept})`, 403);
    }
  }
  // PRINCIPAL can view all

  return application;
};

module.exports = {
  toKolkataCalendarDate,
  calculateCalendarDays,
  generateApplicationId,
  getAdjustmentFaculty,
  notifyAdjustmentFaculty,
  createApplication,
  hodReviewApplication,
  principalReviewApplication,
  getMyApplications,
  getMyAdjustments,
  getPendingHodApplications,
  getDepartmentApplications,
  getPendingPrincipalApplications,
  getAllApplications,
  getApplicationById,
};
