import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { 
  ShieldAlert, 
  User, 
  Mail, 
  BadgeCheck, 
  Building2, 
  Briefcase, 
  Shield, 
  ArrowLeft, 
  Key, 
  CheckCircle2, 
  AlertCircle,
  Phone,
  Calendar
} from 'lucide-react';
import AuthLayout from '../layouts/AuthLayout';
import { DEPARTMENTS, DESIGNATIONS, ROLES } from '../data/demoAccounts';
import { validateEmail } from '../utils/validation';
import { createUserApi, resendCredentialsApi } from '../services/api';

export default function CreateAccount() {
  const navigate = useNavigate();
  const [formData, setFormData] = useState({
    fullName: '',
    employeeId: '',
    email: '',
    department: DEPARTMENTS[0],
    designation: DESIGNATIONS[0], // Assistant Professor
    mobileNumber: '',
    joiningDate: new Date().toISOString().split('T')[0],
    role: 'FACULTY',
    accountStatus: 'ACTIVE',
  });

  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createdModal, setCreatedModal] = useState(null);
  const [resendingEmail, setResendingEmail] = useState(false);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (errors[name]) {
      setErrors((prev) => ({ ...prev, [name]: '' }));
    }
    if (serverError) setServerError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const newErrors = {};

    if (!formData.fullName.trim()) {
      newErrors.fullName = 'Full name is required';
    }

    if (!formData.employeeId.trim()) {
      newErrors.employeeId = 'Employee ID is required';
    }

    if (!formData.email.trim()) {
      newErrors.email = 'Institutional email is required';
    } else if (!validateEmail(formData.email)) {
      newErrors.email = 'Please provide a valid college email format';
    }

    if (!formData.department.trim()) {
      newErrors.department = 'Department is required';
    }

    if (!formData.designation.trim()) {
      newErrors.designation = 'Designation is required';
    }

    if (!formData.mobileNumber.trim()) {
      newErrors.mobileNumber = 'Mobile number is required';
    }

    if (!formData.joiningDate) {
      newErrors.joiningDate = 'Joining date is required';
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }

    setIsSubmitting(true);
    setServerError('');

    try {
      const res = await createUserApi({
        name: formData.fullName.trim(),
        employeeId: formData.employeeId.trim().toUpperCase(),
        staffId: formData.employeeId.trim().toUpperCase(),
        email: formData.email.trim().toLowerCase(),
        department: formData.department.trim(),
        designation: formData.designation.trim(),
        mobileNumber: formData.mobileNumber.trim(),
        joiningDate: formData.joiningDate,
        role: formData.role,
        isActive: formData.accountStatus === 'ACTIVE',
      });

      if (res.success && res.user) {
        setCreatedModal({
          id: res.user.id,
          fullName: res.user.name,
          employeeId: res.user.employeeId,
          email: res.user.email,
          department: res.user.department,
          designation: res.user.designation,
          mobileNumber: res.user.mobileNumber,
          joiningDate: res.user.joiningDate,
          role: res.user.role,
          emailSent: Boolean(res.emailSent),
          emailError: res.emailError || '',
          statusMessage: res.message || '',
        });
      } else {
        setServerError(res.message || 'Failed to create faculty account.');
      }
    } catch {
      setServerError('A network error occurred while communicating with the server.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResendCredentials = async () => {
    if (!createdModal?.id) return;
    setResendingEmail(true);
    try {
      const res = await resendCredentialsApi(createdModal.id);
      if (res.success && res.emailSent) {
        setCreatedModal((prev) => ({
          ...prev,
          emailSent: true,
          emailError: '',
          statusMessage: res.message || `Login credentials have been resent to ${prev.email}.`,
        }));
      } else {
        setCreatedModal((prev) => ({
          ...prev,
          emailSent: false,
          emailError: res.emailError || res.message || 'Unable to deliver credentials email.',
          statusMessage: 'Faculty registered successfully, but credential email could not be sent. Please retry sending credentials.',
        }));
      }
    } catch {
      setCreatedModal((prev) => ({
        ...prev,
        emailSent: false,
        emailError: 'A network error occurred while resending credentials.',
        statusMessage: 'Faculty registered successfully, but credential email could not be sent. Please retry sending credentials.',
      }));
    } finally {
      setResendingEmail(false);
    }
  };

  return (
    <AuthLayout
      title="Register Faculty Account"
      subtitle="Administrative portal for provisioning official faculty and staff accounts."
    >
      {/* Server Error Alert */}
      {serverError && (
        <div className="mb-6 p-3.5 rounded-xl border text-xs flex items-start gap-2.5 bg-rose-50 border-rose-200 text-rose-800 animate-in fade-in duration-150">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold">Creation Error: </span>
            <span>{serverError}</span>
          </div>
        </div>
      )}

      {/* Account Creation Form */}
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Full Name */}
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            Faculty / Staff Full Name <span className="text-rose-500">*</span>
          </label>
          <div className="relative">
            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
              <User className="w-4 h-4" />
            </div>
            <input
              type="text"
              name="fullName"
              value={formData.fullName}
              onChange={handleChange}
              placeholder="e.g. Dr. Arthur Pendelton"
              disabled={isSubmitting}
              className={`w-full pl-9 pr-3 py-2 text-sm rounded-lg border bg-white focus:outline-none transition-colors ${
                errors.fullName
                  ? 'border-error focus:ring-1 focus:ring-error'
                  : 'border-slate-300 focus:border-secondary focus:ring-1 focus:ring-secondary'
              }`}
            />
          </div>
          {errors.fullName && (
            <p className="text-xs text-error mt-1 flex items-center gap-1">
              <AlertCircle className="w-3.5 h-3.5" />
              {errors.fullName}
            </p>
          )}
        </div>

        {/* Employee ID & Email Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Employee ID */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Employee ID <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                <BadgeCheck className="w-4 h-4" />
              </div>
              <input
                type="text"
                name="employeeId"
                value={formData.employeeId}
                onChange={handleChange}
                placeholder="e.g. EMP-2045"
                disabled={isSubmitting}
                className={`w-full pl-9 pr-3 py-2 text-sm rounded-lg border bg-white focus:outline-none uppercase transition-colors ${
                  errors.employeeId
                    ? 'border-error focus:ring-1 focus:ring-error'
                    : 'border-slate-300 focus:border-secondary focus:ring-1 focus:ring-secondary'
                }`}
              />
            </div>
            {errors.employeeId && (
              <p className="text-xs text-error mt-1 flex items-center gap-1">
                <AlertCircle className="w-3.5 h-3.5" />
                {errors.employeeId}
              </p>
            )}
          </div>

          {/* Email Address */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Institutional Email <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                <Mail className="w-4 h-4" />
              </div>
              <input
                type="email"
                name="email"
                value={formData.email}
                onChange={handleChange}
                placeholder="e.g. a.pendelton@college.edu"
                disabled={isSubmitting}
                className={`w-full pl-9 pr-3 py-2 text-sm rounded-lg border bg-white focus:outline-none transition-colors ${
                  errors.email
                    ? 'border-error focus:ring-1 focus:ring-error'
                    : 'border-slate-300 focus:border-secondary focus:ring-1 focus:ring-secondary'
                }`}
              />
            </div>
            {errors.email && (
              <p className="text-xs text-error mt-1 flex items-center gap-1">
                <AlertCircle className="w-3.5 h-3.5" />
                {errors.email}
              </p>
            )}
          </div>
        </div>

        {/* Department & Designation Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Department */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Department <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                <Building2 className="w-4 h-4" />
              </div>
              <select
                name="department"
                value={formData.department}
                onChange={handleChange}
                disabled={isSubmitting}
                className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-secondary focus:ring-1 focus:ring-secondary"
              >
                {DEPARTMENTS.map((dept) => (
                  <option key={dept} value={dept}>
                    {dept}
                  </option>
                ))}
              </select>
            </div>
            {errors.department && (
              <p className="text-xs text-error mt-1">{errors.department}</p>
            )}
          </div>

          {/* Designation */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Designation <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                <Briefcase className="w-4 h-4" />
              </div>
              <select
                name="designation"
                value={formData.designation}
                onChange={handleChange}
                disabled={isSubmitting}
                className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-secondary focus:ring-1 focus:ring-secondary"
              >
                {DESIGNATIONS.map((desig) => (
                  <option key={desig} value={desig}>
                    {desig}
                  </option>
                ))}
              </select>
            </div>
            {errors.designation && (
              <p className="text-xs text-error mt-1">{errors.designation}</p>
            )}
          </div>
        </div>

        {/* Mobile Number & Joining Date Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Mobile Number */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Mobile Number <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                <Phone className="w-4 h-4" />
              </div>
              <input
                type="tel"
                name="mobileNumber"
                value={formData.mobileNumber}
                onChange={handleChange}
                placeholder="e.g. +91 98765 43210"
                disabled={isSubmitting}
                className={`w-full pl-9 pr-3 py-2 text-sm rounded-lg border bg-white focus:outline-none transition-colors ${
                  errors.mobileNumber
                    ? 'border-error focus:ring-1 focus:ring-error'
                    : 'border-slate-300 focus:border-secondary focus:ring-1 focus:ring-secondary'
                }`}
              />
            </div>
            {errors.mobileNumber && (
              <p className="text-xs text-error mt-1 flex items-center gap-1">
                <AlertCircle className="w-3.5 h-3.5" />
                {errors.mobileNumber}
              </p>
            )}
          </div>

          {/* Joining Date */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Joining Date <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                <Calendar className="w-4 h-4" />
              </div>
              <input
                type="date"
                name="joiningDate"
                value={formData.joiningDate}
                onChange={handleChange}
                disabled={isSubmitting}
                className={`w-full pl-9 pr-3 py-2 text-sm rounded-lg border bg-white focus:outline-none transition-colors ${
                  errors.joiningDate
                    ? 'border-error focus:ring-1 focus:ring-error'
                    : 'border-slate-300 focus:border-secondary focus:ring-1 focus:ring-secondary'
                }`}
              />
            </div>
            {errors.joiningDate && (
              <p className="text-xs text-error mt-1 flex items-center gap-1">
                <AlertCircle className="w-3.5 h-3.5" />
                {errors.joiningDate}
              </p>
            )}
          </div>
        </div>

        {/* Role & Status Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Role */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Assigned Role <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                <Shield className="w-4 h-4" />
              </div>
              <select
                name="role"
                value={formData.role}
                onChange={handleChange}
                disabled={isSubmitting}
                className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-secondary focus:ring-1 focus:ring-secondary"
              >
                {ROLES.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label} ({r.value})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Account Status */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Account Status
            </label>
            <select
              name="accountStatus"
              value={formData.accountStatus}
              onChange={handleChange}
              disabled={isSubmitting}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-secondary focus:ring-1 focus:ring-secondary"
            >
              <option value="ACTIVE">Active (Can Log In)</option>
              <option value="INACTIVE">Inactive (Suspended)</option>
            </select>
          </div>
        </div>

        {/* Submit Button */}
        <div className="pt-2">
          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-2.5 px-4 rounded-lg bg-[#0d9488] hover:bg-[#0f766e] text-white text-sm font-semibold tracking-wide flex items-center justify-center gap-2 shadow-sm transition-all duration-150 active:scale-99 disabled:opacity-60 cursor-pointer"
          >
            {isSubmitting ? (
              <div className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />
            ) : (
              'Create Faculty Account'
            )}
          </button>
        </div>
      </form>

      {/* Back Navigation */}
      <div className="mt-6 pt-4 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
        <Link
          to="/dashboard/principal"
          className="inline-flex items-center gap-1.5 text-slate-600 hover:text-primary transition-colors font-medium"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Principal Dashboard
        </Link>
        <Link
          to="/login"
          className="text-secondary hover:text-primary font-medium"
        >
          Portal Login
        </Link>
      </div>

      {/* Confirmation Modal */}
      {createdModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150">
            {createdModal.emailSent ? (
              <div className="flex items-center gap-3 text-emerald-600 mb-4">
                <div className="p-2.5 bg-emerald-50 rounded-xl">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-800">
                    Account Created & Credentials Emailed
                  </h3>
                  <span className="text-xs text-emerald-700 font-medium">
                    Official Account Provisioned
                  </span>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-3 text-amber-600 mb-4">
                <div className="p-2.5 bg-amber-50 rounded-xl">
                  <ShieldAlert className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-800">
                    Account Created – Email Delivery Failed
                  </h3>
                  <span className="text-xs text-amber-700 font-medium">
                    Manual Follow-Up Required
                  </span>
                </div>
              </div>
            )}

            <div className="space-y-3 text-xs bg-slate-50 p-4 rounded-xl border border-slate-200 text-slate-700 mb-4">
              <div className="flex justify-between py-1 border-b border-slate-200/60">
                <span className="text-slate-400">Faculty Name:</span>
                <span className="font-semibold text-slate-800">{createdModal.fullName}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-200/60">
                <span className="text-slate-400">Employee ID:</span>
                <span className="font-semibold text-slate-800">{createdModal.employeeId}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-200/60">
                <span className="text-slate-400">Official Email:</span>
                <span className="font-semibold text-slate-800">{createdModal.email}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-200/60">
                <span className="text-slate-400">Department:</span>
                <span className="font-medium text-slate-700">{createdModal.department}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-200/60">
                <span className="text-slate-400">Designation:</span>
                <span className="font-medium text-slate-700">{createdModal.designation}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-200/60">
                <span className="text-slate-400">Mobile Number:</span>
                <span className="font-medium text-slate-700">{createdModal.mobileNumber}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-slate-200/60">
                <span className="text-slate-400">Joining Date:</span>
                <span className="font-medium text-slate-700">
                  {createdModal.joiningDate ? new Date(createdModal.joiningDate).toLocaleDateString('en-IN') : 'N/A'}
                </span>
              </div>
              <div className="flex justify-between py-1">
                <span className="text-slate-400">Role Assigned:</span>
                <span className="font-bold text-primary">{createdModal.role}</span>
              </div>
            </div>

            {createdModal.emailSent ? (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800 mb-4 flex items-start gap-2">
                <Mail className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <p>
                  Login credentials and a temporary password have been sent to <strong>{createdModal.email}</strong>. For security, the temporary password is not displayed here.
                </p>
              </div>
            ) : (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800 mb-4 space-y-2.5">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <p>
                    {createdModal.statusMessage || 'Faculty registered successfully, but credential email could not be sent. Please retry sending credentials.'}
                    {createdModal.emailError ? ` (${createdModal.emailError})` : ''}
                  </p>
                </div>
                {createdModal.id && (
                  <button
                    type="button"
                    onClick={handleResendCredentials}
                    disabled={resendingEmail}
                    className="w-full py-2 px-3 rounded-lg bg-[#0d9488] hover:bg-[#0f766e] text-white text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer"
                  >
                    {resendingEmail ? 'Resending Credentials...' : 'Retry Sending Credentials'}
                  </button>
                )}
              </div>
            )}

            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setCreatedModal(null)}
                className="flex-1 py-2 px-3 text-xs font-semibold rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
              >
                Register Another User
              </button>
              <Link
                to="/dashboard/principal"
                className="flex-1 py-2 px-3 text-xs font-semibold rounded-lg bg-primary hover:bg-primary-hover text-white text-center transition-colors shadow-xs"
              >
                Back to Dashboard
              </Link>
            </div>
          </div>
        </div>
      )}
    </AuthLayout>
  );
}
