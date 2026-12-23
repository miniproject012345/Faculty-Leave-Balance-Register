const mongoose = require('mongoose');

/**
 * Standard six leave categories required by institutional policy:
 * - 5 paid categories sharing one common annual leave balance
 * - 1 unpaid category (LOP) tracked separately
 */
const DEFAULT_LEAVE_CATEGORIES = [
  {
    name: 'Casual Leave',
    code: 'CASUAL',
    isPaid: true,
    drawsFromSharedBalance: true,
    description: 'Use this for short personal work or family needs. It uses days from your shared paid leave balance.',
  },
  {
    name: 'Duty Leave',
    code: 'DUTY',
    isPaid: true,
    drawsFromSharedBalance: true,
    description: 'Use this when you go for official college work, exams, or meetings. It uses days from your shared paid leave balance.',
  },
  {
    name: 'Commuted Leave',
    code: 'COMMUTED',
    isPaid: true,
    drawsFromSharedBalance: true,
    description: 'Use this when you are sick or need medical rest. It uses days from your shared paid leave balance.',
  },
  {
    name: 'Earned Leave',
    code: 'EARNED',
    isPaid: true,
    drawsFromSharedBalance: true,
    description: 'Use this for planned longer time off that you have earned. It uses days from your shared paid leave balance.',
  },
  {
    name: 'Compensatory Leave',
    code: 'COMPENSATORY',
    isPaid: true,
    drawsFromSharedBalance: true,
    description: 'Use this as a day off after working on a college holiday. It uses days from your shared paid leave balance.',
  },
  {
    name: 'Loss of Pay',
    code: 'LOP',
    isPaid: false,
    drawsFromSharedBalance: false,
    description: 'This is unpaid leave when your paid leaves are used up. It is counted separately and does not cut your paid balance.',
  },
];

const leaveCategorySchema = new mongoose.Schema({
  name: { type: String, required: true },
  code: {
    type: String,
    required: true,
    enum: ['CASUAL', 'LOP', 'DUTY', 'COMMUTED', 'EARNED', 'COMPENSATORY'],
    uppercase: true,
  },
  isPaid: { type: Boolean, required: true },
  drawsFromSharedBalance: { type: Boolean, required: true },
  description: { type: String, default: '' },
});

const policyRevisionSchema = new mongoose.Schema({
  annualEntitlement: { type: Number },
  previousEntitlement: { type: Number },
  newEntitlement: { type: Number },
  revisedAt: { type: Date, default: Date.now },
  revisedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  reason: { type: String, default: '' },
});

const leavePolicySchema = new mongoose.Schema(
  {
    year: {
      type: Number,
      required: true,
      unique: true,
    },
    // Baseline entitlement established at start of year for existing faculty
    baseAnnualEntitlement: {
      type: Number,
      required: [true, 'Base annual entitlement for existing faculty is required'],
      min: [1, 'Base annual entitlement must be at least 1 day'],
    },
    // Currently active annual entitlement (may be revised mid-year)
    currentAnnualEntitlement: {
      type: Number,
      required: [true, 'Annual leave entitlement must be explicitly configured by Principal'],
      min: [1, 'Annual entitlement must be at least 1 day'],
    },
    // Explicit policy establishment date/cutoff.
    // Must be supplied during initial policy configuration.
    // Never silently default to January 1 or Date.now().
    policyEstablishedAt: {
      type: Date,
      required: [true, 'Policy establishment cutoff date is required'],
    },
    calendarYearStart: {
      type: Date,
      required: true,
    },
    calendarYearEnd: {
      type: Date,
      required: true,
    },
    carryForwardAllowed: {
      type: Boolean,
      default: false, // Strictly false: unused balance does not carry forward
    },
    categories: {
      type: [leaveCategorySchema],
      default: DEFAULT_LEAVE_CATEGORIES,
    },
    revisions: [policyRevisionSchema],
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    policyNotes: {
      type: String,
      default:
        'Common annual paid leave balance shared across all 5 paid categories. Loss of Pay (LOP) tracked separately.',
    },
  },
  { 
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Virtual alias: annualEntitlement resolves to current or base entitlement
leavePolicySchema.virtual('annualEntitlement').get(function () {
  return this.currentAnnualEntitlement ?? this.baseAnnualEntitlement;
});

const LeavePolicy = mongoose.model('LeavePolicy', leavePolicySchema);

module.exports = {
  LeavePolicy,
  DEFAULT_LEAVE_CATEGORIES,
};
