import React, { useEffect, useMemo, useState } from 'react';
import { useHRMS } from '../../context/HRMSContext';
import {
  Briefcase,
  Users,
  UserPlus,
  CheckCircle2,
  Check,
  X,
  AlertCircle,
  Clock,
  Award,
  Search,
  MapPin,
  Building2,
  IndianRupee,
  Calendar,
  Mail,
  Phone,
  Columns3,
  PauseCircle,
  PlayCircle,
  Trash2,
  Inbox
} from 'lucide-react';
import { Candidate, JobOpening } from '../../types/hrms';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import './RecruitmentPipeline.css';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STAGE_META: Record<
  Candidate['stage'],
  { accent: string; softBg: string; text: string }
> = {
  Applied: { accent: '#0E7490', softBg: '#ECFEFF', text: '#0E7490' },
  Screening: { accent: '#3B82F6', softBg: '#EFF6FF', text: '#1D4ED8' },
  Shortlisted: { accent: '#06B6D4', softBg: '#ECFEFF', text: '#0E7490' },
  Interview: { accent: '#8B5CF6', softBg: '#F5F3FF', text: '#6D28D9' },
  Selected: { accent: '#F59E0B', softBg: '#FFFBEB', text: '#B45309' },
  Hired: { accent: '#22C55E', softBg: '#F0FDF4', text: '#15803D' },
  Rejected: { accent: '#EF4444', softBg: '#FEF2F2', text: '#B91C1C' }
};

const getInitials = (name?: string) => {
  const parts = String(name || 'C')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'C';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

export const RecruitmentPipeline: React.FC = () => {
  const {
    jobOpenings,
    candidates,
    departments,
    orgStructure,
    addJobOpening,
    updateJobOpeningStatus,
    deleteJobOpening,
    updateCandidateStage,
    referCandidate,
    reviewReferral,
    addEmployee,
    currentUser,
    employees
  } = useHRMS();

  // Strict Role Scoping: HR & CEO manage recruitment pipeline and post jobs
  const isHrOrCeo =
    currentUser.role === 'Super Admin' ||
    currentUser.role === 'CEO' ||
    currentUser.role === 'HR Admin' ||
    currentUser.role === 'HR Manager' ||
    currentUser.role === 'HR' ||
    (currentUser.department &&
      (currentUser.department.toLowerCase() === 'hr' ||
        currentUser.department.toLowerCase() === 'human resources')) ||
    (currentUser.designation &&
      currentUser.designation.toLowerCase().includes('hr')) ||
    currentUser.designation === 'CEO' ||
    (currentUser.designation &&
      currentUser.designation.toLowerCase().includes('ceo'));

  const isEmployeeRole = !isHrOrCeo;
  const canReferCandidate = true;
  const canAcceptReferral = isHrOrCeo;
  const canPostJob = isHrOrCeo;
  const canApprovePipeline = isHrOrCeo;

  const [activeTab, setActiveTab] = useState<'pipeline' | 'referral' | 'jobs'>(() =>
    isEmployeeRole ? 'referral' : 'pipeline'
  );

  useEffect(() => {
    if (isEmployeeRole && activeTab === 'pipeline') {
      setActiveTab('referral');
    }
  }, [activeTab, isEmployeeRole]);

  // Search & Filter states
  const [pipelineSearch, setPipelineSearch] = useState('');
  const [pipelineJobFilter, setPipelineJobFilter] = useState('all');
  const [pipelineSourceFilter, setPipelineSourceFilter] = useState<'all' | 'referral' | 'direct'>('all');

  const [referralSearch, setReferralSearch] = useState('');
  const [referralStatusFilter, setReferralStatusFilter] = useState<'all' | 'Pending' | 'Accepted' | 'Rejected'>('all');

  const [jobSearch, setJobSearch] = useState('');
  const [jobStatusFilter, setJobStatusFilter] = useState<'all' | 'Active' | 'Closed'>('all');

  // Modals
  const [showAddJobModal, setShowAddJobModal] = useState(false);
  const [showReferralModal, setShowReferralModal] = useState(false);
  const [jobToDelete, setJobToDelete] = useState<JobOpening | null>(null);

  // Quick review modal state for HR & CEO
  const [selectedReferral, setSelectedReferral] = useState<Candidate | null>(null);
  const [reviewActionType, setReviewActionType] = useState<'accept' | 'reject' | 'hire'>('accept');
  const [reviewNotes, setReviewNotes] = useState('');

  // Department name lookup map (fixes raw UUID display in any job opening)
  const departmentOptions = useMemo(() => {
    const names = new Set<string>();
    departments.forEach(d => {
      if (d.name && d.name.trim()) names.add(d.name.trim());
    });
    (orgStructure?.departments || []).forEach(name => {
      if (name && name.trim()) names.add(name.trim());
    });
    const list = Array.from(names);
    return list.length > 0 ? list : ['Engineering', 'Sales', 'Operations', 'HR', 'Design'];
  }, [departments, orgStructure?.departments]);

  const deptNameById = useMemo(() => {
    const map = new Map<string, string>();
    departments.forEach(d => {
      if (d.id && d.name) map.set(d.id.toLowerCase(), d.name);
    });
    return map;
  }, [departments]);

  const resolveDepartmentName = (rawDept?: string, fallbackTitle?: string) => {
    const clean = String(rawDept || '').trim();
    if (!clean) return 'General';
    const mapped = deptNameById.get(clean.toLowerCase());
    if (mapped) return mapped;
    if (UUID_REGEX.test(clean)) {
      // Fallback: match job title to known department if UUID wasn't in local list yet
      if (fallbackTitle) {
        const byTitle = departmentOptions.find(
          d => d.toLowerCase() === fallbackTitle.trim().toLowerCase()
        );
        if (byTitle) return byTitle;
      }
      return 'General';
    }
    return clean;
  };

  const [jobForm, setJobForm] = useState({
    title: '',
    department: departmentOptions[0] || 'Engineering',
    location: 'Chennai, TN',
    type: 'Full-Time' as JobOpening['type'],
    experience: '1-3 years',
    positions: 1,
    salaryRange: '₹4L - ₹8L',
    description: ''
  });

  const [referralForm, setReferralForm] = useState({
    name: '',
    email: '',
    phone: '',
    jobId: jobOpenings[0]?.id || '',
    notes: ''
  });
  const [referralError, setReferralError] = useState<string | null>(null);

  useEffect(() => {
    if (!referralForm.jobId && jobOpenings.length > 0) {
      setReferralForm(prev => ({ ...prev, jobId: jobOpenings[0].id }));
    }
  }, [jobOpenings, referralForm.jobId]);

  const sanitizeCandidateName = (value: string) =>
    value.replace(/[^A-Za-z\s.'-]/g, '').replace(/\s{2,}/g, ' ');
  const sanitizePhoneNumber = (value: string) => value.replace(/\D/g, '').slice(0, 10);

  const openReferralModalForJob = (jobId?: string) => {
    setReferralError(null);
    const activeJob = jobOpenings.find(j => j.status === 'Active') || jobOpenings[0];
    setReferralForm(prev => ({
      ...prev,
      jobId: jobId || prev.jobId || activeJob?.id || ''
    }));
    setShowReferralModal(true);
  };

  const handleCreateJob = (e: React.FormEvent) => {
    e.preventDefault();
    if (!jobForm.title.trim()) return;
    addJobOpening({
      title: jobForm.title.trim(),
      department: jobForm.department || departmentOptions[0] || 'General',
      location: jobForm.location.trim() || 'Headquarters',
      type: jobForm.type,
      experience: jobForm.experience.trim() || '1-3 years',
      positions: Math.max(1, Number(jobForm.positions) || 1),
      salaryRange: jobForm.salaryRange.trim(),
      status: 'Active',
      description: jobForm.description.trim()
    });
    setJobForm({
      title: '',
      department: departmentOptions[0] || 'Engineering',
      location: 'Chennai, TN',
      type: 'Full-Time',
      experience: '1-3 years',
      positions: 1,
      salaryRange: '₹4L - ₹8L',
      description: ''
    });
    setShowAddJobModal(false);
  };

  const handleReferral = (e: React.FormEvent) => {
    e.preventDefault();
    const candidateName = referralForm.name.trim();
    const candidateEmail = referralForm.email.trim();
    const phoneNumber = sanitizePhoneNumber(referralForm.phone);

    if (!candidateName) {
      setReferralError('Candidate full name is required.');
      return;
    }
    if (!/^[A-Za-z][A-Za-z\s.'-]*$/.test(candidateName)) {
      setReferralError('Candidate name must contain letters only.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidateEmail)) {
      setReferralError('Please enter a valid candidate email address.');
      return;
    }
    if (phoneNumber && phoneNumber.length !== 10) {
      setReferralError('Phone number must be exactly 10 digits.');
      return;
    }

    const targetJob = jobOpenings.find(j => j.id === referralForm.jobId) || jobOpenings[0];
    referCandidate({
      jobId: targetJob?.id || referralForm.jobId || 'JOB-GENERAL',
      jobTitle: targetJob?.title || 'Open Role',
      name: candidateName,
      email: candidateEmail,
      phone: phoneNumber,
      referrerEmployeeId: currentUser.employeeId || '',
      referrerName: `${currentUser.name} (${isHrOrCeo ? currentUser.role : 'Employee'})`,
      rating: 5,
      notes: referralForm.notes.trim()
    });
    setReferralForm({
      name: '',
      email: '',
      phone: '',
      jobId: jobOpenings[0]?.id || '',
      notes: ''
    });
    setReferralError(null);
    setShowReferralModal(false);
  };

  // Convert Hired candidate to Employee directly
  const convertCandidateToEmployee = (cand: Candidate) => {
    const matchedJob = jobOpenings.find(j => j.id === cand.jobId);
    const resolvedDept = matchedJob
      ? resolveDepartmentName(matchedJob.department, matchedJob.title)
      : departmentOptions[0] || 'Operations';

    const nameParts = cand.name.trim().split(/\s+/);
    addEmployee({
      employeeId: '',
      firstName: nameParts[0] || cand.name,
      lastName: nameParts.slice(1).join(' ') || 'Staff',
      email: cand.email,
      phone: cand.phone,
      dob: '1995-01-01',
      gender: 'Other',
      address: 'VRM Company Onboarding',
      department: resolvedDept,
      designation: cand.jobTitle,
      reportingManagerId: employees[0]?.employeeId || 'EMP-000',
      reportingManagerName: employees[0]
        ? `${employees[0].firstName} ${employees[0].lastName}`.trim()
        : 'Velmurugan',
      joiningDate: new Date().toISOString().split('T')[0],
      employmentType: 'Full-Time',
      status: 'Active',
      avatar: '',
      basicSalary: 12000,
      allowances: { hra: 3000, transport: 1000, medical: 500, special: 1000 },
      bankDetails: {
        bankName: 'HDFC Bank',
        accountNumber: '50100223344',
        ifscCode: 'HDFC0001',
        branch: 'Chennai Main'
      },
      attendanceMethod: 'Face Scan',
      gpsAllowed: true,
      faceRegistered: false,
      documents: []
    });
    updateCandidateStage(cand.id, 'Hired');
  };

  const handleExecuteReview = () => {
    if (!selectedReferral) return;
    const reviewerTitle =
      currentUser.role === 'Super Admin' || currentUser.role === 'CEO' ? 'CEO' : 'HR';
    const reviewerSignature = `${currentUser.name} (${reviewerTitle})`;

    if (reviewActionType === 'accept') {
      reviewReferral(
        selectedReferral.id,
        'Accepted',
        reviewerSignature,
        reviewNotes || 'Referral accepted by executive management for interview scheduling.',
        'Interview'
      );
    } else if (reviewActionType === 'reject') {
      reviewReferral(
        selectedReferral.id,
        'Rejected',
        reviewerSignature,
        reviewNotes || 'Referral rejected after review.',
        'Rejected'
      );
    } else if (reviewActionType === 'hire') {
      reviewReferral(
        selectedReferral.id,
        'Accepted',
        reviewerSignature,
        reviewNotes || 'Referral accepted and approved for immediate onboarding.',
        'Hired'
      );
      convertCandidateToEmployee(selectedReferral);
    }

    setSelectedReferral(null);
    setReviewNotes('');
  };

  const stages: Candidate['stage'][] = [
    'Applied',
    'Screening',
    'Interview',
    'Selected',
    'Hired',
    'Rejected'
  ];

  // Role-scoped candidates
  const normalizePerson = (value?: string) =>
    (value || '').replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();
  const currentEmployeeId = (currentUser.employeeId || '').trim().toLowerCase();
  const currentUserName = normalizePerson(currentUser.name);

  const visibleCandidates = useMemo(() => {
    if (isHrOrCeo) return candidates;
    return candidates.filter(candidate => {
      const referrerId = (candidate.referrerEmployeeId || '').trim().toLowerCase();
      const referrerName = normalizePerson(candidate.referrerName);
      return Boolean(
        (currentEmployeeId && referrerId === currentEmployeeId) ||
          (currentUserName && referrerName === currentUserName)
      );
    });
  }, [candidates, isHrOrCeo, currentEmployeeId, currentUserName]);

  const referralCandidates = useMemo(
    () => visibleCandidates.filter(c => Boolean(c.referrerName)),
    [visibleCandidates]
  );

  const pendingReferralsCount = useMemo(
    () => referralCandidates.filter(c => (c.referralStatus || 'Pending') === 'Pending').length,
    [referralCandidates]
  );
  const acceptedReferralsCount = useMemo(
    () => referralCandidates.filter(c => c.referralStatus === 'Accepted').length,
    [referralCandidates]
  );
  const hiredReferralsCount = useMemo(
    () => referralCandidates.filter(c => c.stage === 'Hired').length,
    [referralCandidates]
  );

  // Enriched Job Openings with resolved department names + live candidate counts
  const enrichedJobs = useMemo(() => {
    return jobOpenings.map(job => {
      const deptName = resolveDepartmentName(job.department, job.title);
      const jId = String(job.id || '');
      const jTitle = String(job.title || '').trim().toLowerCase();
      const liveApplicants = candidates.filter(
        c =>
          (jId && String(c.jobId || '') === jId) ||
          (jTitle && String(c.jobTitle || '').trim().toLowerCase() === jTitle)
      ).length;
      return {
        ...job,
        department: deptName,
        applicantsCount: Math.max(liveApplicants, job.applicantsCount || 0)
      };
    });
  }, [jobOpenings, candidates, deptNameById, departmentOptions]);

  const activeJobsCount = useMemo(
    () => enrichedJobs.filter(j => j.status === 'Active').length,
    [enrichedJobs]
  );

  // Filtered Pipeline Candidates
  const filteredPipelineCandidates = useMemo(() => {
    const q = pipelineSearch.trim().toLowerCase();
    return visibleCandidates.filter(c => {
      if (pipelineJobFilter !== 'all' && c.jobId !== pipelineJobFilter) return false;
      if (pipelineSourceFilter === 'referral' && !c.referrerName) return false;
      if (pipelineSourceFilter === 'direct' && c.referrerName) return false;
      if (!q) return true;
      return [c.name, c.email, c.phone, c.jobTitle, c.referrerName, c.stage]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [visibleCandidates, pipelineSearch, pipelineJobFilter, pipelineSourceFilter]);

  // Filtered Referrals Table rows
  const filteredReferrals = useMemo(() => {
    const q = referralSearch.trim().toLowerCase();
    return referralCandidates.filter(c => {
      const st = c.referralStatus || 'Pending';
      if (referralStatusFilter !== 'all' && st !== referralStatusFilter) return false;
      if (!q) return true;
      return [c.name, c.email, c.phone, c.jobTitle, c.referrerName, c.referrerEmployeeId, c.notes]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [referralCandidates, referralSearch, referralStatusFilter]);

  // Filtered Job Openings
  const filteredJobs = useMemo(() => {
    const q = jobSearch.trim().toLowerCase();
    return enrichedJobs.filter(j => {
      if (isEmployeeRole && j.status === 'Closed') return false;
      if (jobStatusFilter !== 'all' && j.status !== jobStatusFilter) return false;
      if (!q) return true;
      return [j.title, j.department, j.location, j.type, j.salaryRange, j.description]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [enrichedJobs, isEmployeeRole, jobSearch, jobStatusFilter]);

  return (
    <div className="rp-root">
      {/* Page Header */}
      <div className="rp-header">
        <div className="rp-title-block">
          <h1>{isEmployeeRole ? 'Employee Referral Portal' : 'Recruitment & Referral Portal'}</h1>
          <p>
            {isEmployeeRole
              ? 'Explore active openings and refer skilled candidates directly to HR & leadership'
              : 'Track hiring stages, review employee referrals, and manage company job openings'}
          </p>
        </div>

        <div className="rp-header-actions">
          {canReferCandidate && (
            <button
              type="button"
              className={canPostJob ? 'rp-btn-secondary' : 'rp-btn-primary'}
              onClick={() => openReferralModalForJob()}
            >
              <UserPlus size={16} />
              <span>Refer Candidate</span>
            </button>
          )}
          {canPostJob && (
            <button
              type="button"
              className="rp-btn-primary"
              onClick={() => setShowAddJobModal(true)}
            >
              <Briefcase size={16} />
              <span>Post Job Opening</span>
            </button>
          )}
        </div>
      </div>

      {/* Segmented Navigation Bar */}
      <div className="rp-tabs-row">
        <div className="rp-segmented-tabs" role="tablist" aria-label="Recruitment Sections">
          {!isEmployeeRole && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'pipeline'}
              className={`rp-tab-btn ${activeTab === 'pipeline' ? 'active' : ''}`}
              onClick={() => setActiveTab('pipeline')}
            >
              <Columns3 size={16} />
              <span>Application Pipeline</span>
              <span className="rp-tab-count">{visibleCandidates.length}</span>
            </button>
          )}

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'referral'}
            className={`rp-tab-btn ${activeTab === 'referral' ? 'active' : ''}`}
            onClick={() => setActiveTab('referral')}
          >
            <Users size={16} />
            <span>{isEmployeeRole ? 'My Referrals' : 'Employee Referrals'}</span>
            <span className="rp-tab-count">{referralCandidates.length}</span>
            {pendingReferralsCount > 0 && (
              <span className="rp-tab-alert">{pendingReferralsCount} Pending</span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'jobs'}
            className={`rp-tab-btn ${activeTab === 'jobs' ? 'active' : ''}`}
            onClick={() => setActiveTab('jobs')}
          >
            <Briefcase size={16} />
            <span>{isEmployeeRole ? 'Open Job Openings' : 'Job Openings'}</span>
            <span className="rp-tab-count">
              {isEmployeeRole ? activeJobsCount : enrichedJobs.length}
            </span>
          </button>
        </div>
      </div>

      {/* =====================================================================
          TAB 1: KANBAN PIPELINE BOARD (HR & CEO)
          ===================================================================== */}
      {activeTab === 'pipeline' && !isEmployeeRole && (
        <>
          <div className="rp-toolbar">
            <div className="rp-toolbar-left">
              <div className="rp-search-wrap">
                <Search size={15} className="rp-search-icon" />
                <input
                  type="text"
                  className="rp-search-input"
                  placeholder="Search candidates by name, email, role, or referrer..."
                  value={pipelineSearch}
                  onChange={e => setPipelineSearch(e.target.value)}
                />
              </div>

              <select
                className="rp-select"
                value={pipelineJobFilter}
                onChange={e => setPipelineJobFilter(e.target.value)}
                aria-label="Filter by job opening"
              >
                <option value="all">All Job Openings ({enrichedJobs.length})</option>
                {enrichedJobs.map(j => (
                  <option key={j.id} value={j.id}>
                    {j.title} — {j.department}
                  </option>
                ))}
              </select>
            </div>

            <div className="rp-toolbar-right">
              <div className="rp-filter-pills" role="group" aria-label="Candidate Source">
                {(
                  [
                    ['all', 'All'],
                    ['referral', 'Referrals'],
                    ['direct', 'Direct']
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    className={`rp-filter-pill ${pipelineSourceFilter === val ? 'active' : ''}`}
                    onClick={() => setPipelineSourceFilter(val)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="rp-kanban-scroll">
            <div className="rp-kanban-board">
              {stages.map(stage => {
                const stageCandidates = filteredPipelineCandidates.filter(c => c.stage === stage);
                const meta = STAGE_META[stage];

                return (
                  <div
                    key={stage}
                    className="rp-kanban-col"
                    style={{ '--stage-accent': meta.accent } as React.CSSProperties}
                  >
                    <div className="rp-kanban-col-header">
                      <span className="rp-stage-title">
                        <span className="rp-stage-dot" />
                        {stage}
                      </span>
                      <span className="rp-stage-count">{stageCandidates.length}</span>
                    </div>

                    <div className="rp-kanban-col-body">
                      {stageCandidates.length === 0 ? (
                        <div className="rp-kanban-empty">
                          <Inbox size={20} style={{ opacity: 0.45 }} />
                          <span>No candidates in {stage}</span>
                        </div>
                      ) : (
                        stageCandidates.map(c => {
                          const isReferral = Boolean(c.referrerName);
                          const refStatus = c.referralStatus || (isReferral ? 'Pending' : undefined);
                          const refClass =
                            refStatus === 'Accepted'
                              ? 'accepted'
                              : refStatus === 'Rejected'
                              ? 'rejected'
                              : 'pending';

                          return (
                            <div key={c.id} className="rp-kanban-card">
                              <div className="rp-cand-head">
                                <span className="rp-avatar">{getInitials(c.name)}</span>
                                <div style={{ minWidth: 0 }}>
                                  <h4 className="rp-cand-name">{c.name}</h4>
                                  <p className="rp-cand-role">{c.jobTitle || 'Open Role'}</p>
                                </div>
                              </div>

                              <div className="rp-cand-meta">
                                {c.email && (
                                  <span className="rp-cand-meta-row" title={c.email}>
                                    <Mail size={11} />
                                    {c.email}
                                  </span>
                                )}
                                {c.appliedDate && (
                                  <span className="rp-cand-meta-row">
                                    <Calendar size={11} />
                                    {formatDateDDMMYYYY(c.appliedDate)}
                                  </span>
                                )}
                              </div>

                              {isReferral && (
                                <span
                                  className={`rp-ref-chip ${refClass}`}
                                  title={`Referred by ${c.referrerName}`}
                                >
                                  {refStatus === 'Accepted'
                                    ? 'Accepted'
                                    : refStatus === 'Rejected'
                                    ? 'Rejected'
                                    : 'Ref Pending'}{' '}
                                  · {c.referrerName}
                                </span>
                              )}

                              {canApprovePipeline ? (
                                <div>
                                  <select
                                    className="rp-stage-select"
                                    value={c.stage}
                                    aria-label={`Change stage for ${c.name}`}
                                    onChange={e => {
                                      const newStg = e.target.value as Candidate['stage'];
                                      if (newStg === 'Hired') {
                                        setSelectedReferral(c);
                                        setReviewActionType('hire');
                                      } else {
                                        updateCandidateStage(c.id, newStg);
                                      }
                                    }}
                                  >
                                    {stages.map(s => (
                                      <option key={s} value={s}>
                                        {s}
                                      </option>
                                    ))}
                                  </select>

                                  {isReferral && refStatus === 'Pending' && (
                                    <button
                                      type="button"
                                      className="rp-quick-accept"
                                      onClick={() => {
                                        setSelectedReferral(c);
                                        setReviewActionType('accept');
                                      }}
                                    >
                                      <Check size={12} />
                                      Review Referral
                                    </button>
                                  )}
                                </div>
                              ) : (
                                <span className="rp-status-badge active">Stage: {c.stage}</span>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      {/* =====================================================================
          TAB 2: EMPLOYEE REFERRAL PORTAL
          ===================================================================== */}
      {activeTab === 'referral' && (
        <>
          {/* 4 Executive KPI Cards */}
          <div className="rp-kpi-grid">
            <div className="rp-kpi-card">
              <div className="rp-kpi-top">
                <span className="rp-kpi-label">
                  {isEmployeeRole ? 'My Total Referrals' : 'Total Referrals'}
                </span>
                <span className="rp-kpi-icon cyan">
                  <Users size={18} />
                </span>
              </div>
              <div className="rp-kpi-value">{referralCandidates.length}</div>
              <div className="rp-kpi-sub">Submitted via referral portal</div>
            </div>

            <div className="rp-kpi-card">
              <div className="rp-kpi-top">
                <span className="rp-kpi-label">Pending HR / CEO Review</span>
                <span className="rp-kpi-icon amber">
                  <Clock size={18} />
                </span>
              </div>
              <div className="rp-kpi-value">{pendingReferralsCount}</div>
              <div className="rp-kpi-sub">Awaiting executive decision</div>
            </div>

            <div className="rp-kpi-card">
              <div className="rp-kpi-top">
                <span className="rp-kpi-label">Accepted Referrals</span>
                <span className="rp-kpi-icon green">
                  <CheckCircle2 size={18} />
                </span>
              </div>
              <div className="rp-kpi-value">{acceptedReferralsCount}</div>
              <div className="rp-kpi-sub">Approved by HR & CEO</div>
            </div>

            <div className="rp-kpi-card">
              <div className="rp-kpi-top">
                <span className="rp-kpi-label">Hired from Referrals</span>
                <span className="rp-kpi-icon purple">
                  <Award size={18} />
                </span>
              </div>
              <div className="rp-kpi-value">{hiredReferralsCount}</div>
              <div className="rp-kpi-sub">Onboarded as team members</div>
            </div>
          </div>

          {/* Referrals Table Card */}
          <div className="rp-table-card">
            <div className="rp-table-header">
              <div className="rp-table-title-wrap">
                <h3>Referred Candidate Applications</h3>
                <span className="rp-count-pill">
                  {filteredReferrals.length} {filteredReferrals.length === 1 ? 'referral' : 'referrals'}
                </span>
              </div>

              <div className="rp-table-controls">
                <div className="rp-search-wrap" style={{ minWidth: '220px' }}>
                  <Search size={15} className="rp-search-icon" />
                  <input
                    type="text"
                    className="rp-search-input"
                    placeholder="Search candidate, role, or referrer..."
                    value={referralSearch}
                    onChange={e => setReferralSearch(e.target.value)}
                  />
                </div>

                <div className="rp-filter-pills" role="group" aria-label="Referral Status Filter">
                  {(['all', 'Pending', 'Accepted', 'Rejected'] as const).map(status => (
                    <button
                      key={status}
                      type="button"
                      className={`rp-filter-pill ${referralStatusFilter === status ? 'active' : ''}`}
                      onClick={() => setReferralStatusFilter(status)}
                    >
                      {status === 'all' ? 'All' : status}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="table-responsive">
              <table className="rp-table">
                <thead>
                  <tr>
                    <th style={{ minWidth: '210px' }}>Candidate</th>
                    <th style={{ minWidth: '180px' }}>Target Position</th>
                    <th style={{ minWidth: '160px' }}>Referred By</th>
                    <th style={{ minWidth: '115px' }}>Applied Date</th>
                    <th style={{ minWidth: '175px' }}>Referral Status</th>
                    <th style={{ minWidth: '120px' }}>Pipeline Stage</th>
                    <th style={{ minWidth: '185px', textAlign: 'right' }}>
                      {canAcceptReferral ? 'HR & CEO Actions' : 'Review Status'}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredReferrals.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ padding: 0 }}>
                        <div className="rp-empty-state">
                          <span className="rp-empty-icon">
                            <Users size={26} />
                          </span>
                          <h4>
                            {referralCandidates.length === 0
                              ? 'No candidate referrals yet'
                              : 'No matching referrals found'}
                          </h4>
                          <p>
                            {referralCandidates.length === 0
                              ? 'Submit a candidate referral for any open position and track HR & CEO review progress in real time.'
                              : 'Try adjusting your search query or status filter to see more candidate referrals.'}
                          </p>
                          {canReferCandidate && referralCandidates.length === 0 && (
                            <button
                              type="button"
                              className="rp-btn-primary"
                              style={{ marginTop: '6px' }}
                              onClick={() => openReferralModalForJob()}
                            >
                              <UserPlus size={16} />
                              <span>Refer First Candidate</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ) : (
                    filteredReferrals.map(c => {
                      const referralStatus = c.referralStatus || 'Pending';
                      const stageMeta = STAGE_META[c.stage] || STAGE_META.Applied;

                      return (
                        <tr key={c.id}>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                              <span className="rp-avatar">{getInitials(c.name)}</span>
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 700, color: '#1E293B', fontSize: '0.86rem' }}>
                                  {c.name}
                                </div>
                                <div style={{ fontSize: '0.75rem', color: '#64748B' }}>{c.email}</div>
                                {c.phone && (
                                  <div
                                    style={{
                                      fontSize: '0.72rem',
                                      color: '#94A3B8',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '4px'
                                    }}
                                  >
                                    <Phone size={10} />
                                    {c.phone}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>

                          <td>
                            <div style={{ fontWeight: 700, color: '#1E293B', fontSize: '0.84rem' }}>
                              {c.jobTitle || 'Open Role'}
                            </div>
                            {c.notes && (
                              <div
                                style={{
                                  fontSize: '0.73rem',
                                  color: '#64748B',
                                  marginTop: '3px',
                                  fontStyle: 'italic'
                                }}
                              >
                                "{c.notes}"
                              </div>
                            )}
                          </td>

                          <td>
                            <div style={{ fontWeight: 700, color: '#0E7490', fontSize: '0.83rem' }}>
                              {c.referrerName || 'Employee'}
                            </div>
                            <span
                              style={{
                                display: 'inline-block',
                                marginTop: '2px',
                                fontSize: '0.7rem',
                                fontWeight: 600,
                                color: '#475569',
                                background: '#F1F5F9',
                                padding: '2px 7px',
                                borderRadius: '6px'
                              }}
                            >
                              {c.referrerEmployeeId || 'EMP-REF'}
                            </span>
                          </td>

                          <td>
                            <span style={{ fontSize: '0.8rem', color: '#475569', whiteSpace: 'nowrap' }}>
                              {formatDateDDMMYYYY(c.appliedDate)}
                            </span>
                          </td>

                          <td>
                            {referralStatus === 'Pending' && (
                              <span
                                style={{
                                  fontSize: '0.73rem',
                                  fontWeight: 700,
                                  padding: '4px 10px',
                                  borderRadius: '9999px',
                                  background: '#FEF3C7',
                                  color: '#B45309',
                                  border: '1px solid #FDE68A',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '5px'
                                }}
                              >
                                <Clock size={12} /> Pending Review
                              </span>
                            )}

                            {referralStatus === 'Accepted' && (
                              <div>
                                <span
                                  style={{
                                    fontSize: '0.73rem',
                                    fontWeight: 700,
                                    padding: '4px 10px',
                                    borderRadius: '9999px',
                                    background: '#DCFCE7',
                                    color: '#15803D',
                                    border: '1px solid #BBF7D0',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '5px'
                                  }}
                                >
                                  <Check size={12} /> Accepted
                                </span>
                                {c.referralReviewedBy && (
                                  <div style={{ fontSize: '0.7rem', color: '#166534', marginTop: '4px' }}>
                                    By {c.referralReviewedBy}
                                  </div>
                                )}
                              </div>
                            )}

                            {referralStatus === 'Rejected' && (
                              <div>
                                <span
                                  style={{
                                    fontSize: '0.73rem',
                                    fontWeight: 700,
                                    padding: '4px 10px',
                                    borderRadius: '9999px',
                                    background: '#FEE2E2',
                                    color: '#B91C1C',
                                    border: '1px solid #FECACA',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '5px'
                                  }}
                                >
                                  <X size={12} /> Rejected
                                </span>
                                {c.referralReviewedBy && (
                                  <div style={{ fontSize: '0.7rem', color: '#991B1B', marginTop: '4px' }}>
                                    By {c.referralReviewedBy}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>

                          <td>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px',
                                padding: '4px 10px',
                                borderRadius: '9999px',
                                fontSize: '0.74rem',
                                fontWeight: 700,
                                background: stageMeta.softBg,
                                color: stageMeta.text
                              }}
                            >
                              <span
                                style={{
                                  width: '6px',
                                  height: '6px',
                                  borderRadius: '9999px',
                                  background: stageMeta.accent
                                }}
                              />
                              {c.stage}
                            </span>
                          </td>

                          <td style={{ textAlign: 'right' }}>
                            {canAcceptReferral ? (
                              <div
                                style={{
                                  display: 'inline-flex',
                                  justifyContent: 'flex-end',
                                  gap: '6px',
                                  flexWrap: 'wrap'
                                }}
                              >
                                {referralStatus === 'Pending' && (
                                  <>
                                    <button
                                      type="button"
                                      className="rp-btn-primary"
                                      style={{ height: '32px', padding: '0 12px', fontSize: '0.76rem', borderRadius: '9px' }}
                                      onClick={() => {
                                        setSelectedReferral(c);
                                        setReviewActionType('accept');
                                      }}
                                    >
                                      <Check size={13} /> Accept
                                    </button>
                                    <button
                                      type="button"
                                      className="rp-btn-danger-soft"
                                      style={{ height: '32px', padding: '0 11px', fontSize: '0.76rem', borderRadius: '9px' }}
                                      onClick={() => {
                                        setSelectedReferral(c);
                                        setReviewActionType('reject');
                                      }}
                                    >
                                      <X size={13} /> Reject
                                    </button>
                                  </>
                                )}

                                {referralStatus === 'Accepted' && c.stage !== 'Hired' && (
                                  <button
                                    type="button"
                                    className="rp-btn-primary"
                                    style={{
                                      height: '32px',
                                      padding: '0 12px',
                                      fontSize: '0.76rem',
                                      borderRadius: '9px',
                                      background: '#16A34A'
                                    }}
                                    onClick={() => {
                                      setSelectedReferral(c);
                                      setReviewActionType('hire');
                                    }}
                                  >
                                    <Award size={13} /> Hire as Employee
                                  </button>
                                )}

                                {c.stage === 'Hired' && (
                                  <span
                                    style={{
                                      fontSize: '0.76rem',
                                      color: '#15803D',
                                      fontWeight: 700,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '4px'
                                    }}
                                  >
                                    <CheckCircle2 size={14} /> Active Employee
                                  </span>
                                )}

                                {referralStatus === 'Rejected' && (
                                  <span style={{ fontSize: '0.75rem', color: '#94A3B8', fontWeight: 500 }}>
                                    Decision Finalized
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span style={{ fontSize: '0.76rem', color: '#64748B', fontWeight: 600 }}>
                                {referralStatus === 'Pending' && 'Awaiting HR / CEO Review'}
                                {referralStatus === 'Accepted' && 'Approved by Executive Panel'}
                                {referralStatus === 'Rejected' && 'Referral Declined'}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* =====================================================================
          TAB 3: ACTIVE JOB OPENINGS
          ===================================================================== */}
      {activeTab === 'jobs' && (
        <>
          <div className="rp-toolbar">
            <div className="rp-toolbar-left">
              <div className="rp-search-wrap">
                <Search size={15} className="rp-search-icon" />
                <input
                  type="text"
                  className="rp-search-input"
                  placeholder="Search job titles, departments, or locations..."
                  value={jobSearch}
                  onChange={e => setJobSearch(e.target.value)}
                />
              </div>

              {!isEmployeeRole && (
                <div className="rp-filter-pills" role="group" aria-label="Job Status Filter">
                  {(['all', 'Active', 'Closed'] as const).map(status => (
                    <button
                      key={status}
                      type="button"
                      className={`rp-filter-pill ${jobStatusFilter === status ? 'active' : ''}`}
                      onClick={() => setJobStatusFilter(status)}
                    >
                      {status === 'all' ? 'All' : status}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="rp-toolbar-right">
              <span className="rp-count-pill">
                Showing {filteredJobs.length} of{' '}
                {isEmployeeRole ? activeJobsCount : enrichedJobs.length}{' '}
                {enrichedJobs.length === 1 ? 'opening' : 'openings'}
              </span>
            </div>
          </div>

          {filteredJobs.length === 0 ? (
            <div className="rp-table-card">
              <div className="rp-empty-state">
                <span className="rp-empty-icon">
                  <Briefcase size={26} />
                </span>
                <h4>
                  {enrichedJobs.length === 0
                    ? 'No job openings published yet'
                    : 'No job openings match your filters'}
                </h4>
                <p>
                  {canPostJob
                    ? 'Publish your first job vacancy to start receiving applications and employee referrals across web and mobile.'
                    : 'There are currently no open roles matching your search. Check back soon or submit a general referral.'}
                </p>
                {canPostJob && enrichedJobs.length === 0 && (
                  <button
                    type="button"
                    className="rp-btn-primary"
                    style={{ marginTop: '6px' }}
                    onClick={() => setShowAddJobModal(true)}
                  >
                    <Briefcase size={16} />
                    <span>Post First Job Opening</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className={`rp-jobs-grid ${filteredJobs.length === 1 ? 'single-card' : ''}`}>
              {filteredJobs.map(job => {
                const isClosed = job.status === 'Closed';
                const statusClass =
                  job.status === 'Active' ? 'active' : job.status === 'Draft' ? 'draft' : 'closed';

                return (
                  <div key={job.id} className="rp-job-card">
                    <div className="rp-job-head">
                      <div className="rp-job-title-row">
                        <span className="rp-job-icon-badge">
                          <Briefcase size={20} />
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <h4 className="rp-job-title">{job.title}</h4>
                          <div className="rp-job-sub">
                            <span>{job.department}</span>
                            <span>·</span>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                              <MapPin size={12} />
                              {job.location || 'Headquarters'}
                            </span>
                          </div>
                        </div>
                      </div>

                      <span className={`rp-status-badge ${statusClass}`}>
                        <span className="rp-status-dot" />
                        {job.status}
                      </span>
                    </div>

                    {job.description && <p className="rp-job-desc">{job.description}</p>}

                    <div className="rp-job-meta-grid">
                      <div className="rp-job-meta-item">
                        <Building2 size={15} className="rp-job-meta-icon" />
                        <div style={{ minWidth: 0 }}>
                          <div className="rp-job-meta-label">Department</div>
                          <div className="rp-job-meta-val" title={job.department}>
                            {job.department}
                          </div>
                        </div>
                      </div>

                      <div className="rp-job-meta-item">
                        <IndianRupee size={15} className="rp-job-meta-icon" />
                        <div style={{ minWidth: 0 }}>
                          <div className="rp-job-meta-label">Salary Range</div>
                          <div className="rp-job-meta-val">
                            {job.salaryRange && job.salaryRange.trim()
                              ? job.salaryRange
                              : 'Competitive / TBD'}
                          </div>
                        </div>
                      </div>

                      <div className="rp-job-meta-item">
                        <Clock size={15} className="rp-job-meta-icon" />
                        <div style={{ minWidth: 0 }}>
                          <div className="rp-job-meta-label">Experience & Type</div>
                          <div className="rp-job-meta-val">
                            {job.experience || '1-3 years'} · {job.type || 'Full-Time'}
                          </div>
                        </div>
                      </div>

                      <div className="rp-job-meta-item">
                        <Users size={15} className="rp-job-meta-icon" />
                        <div style={{ minWidth: 0 }}>
                          <div className="rp-job-meta-label">Applicants</div>
                          <div className="rp-job-meta-val">
                            {job.applicantsCount}{' '}
                            {job.applicantsCount === 1 ? 'Candidate' : 'Candidates'} ·{' '}
                            {job.positions || 1} {job.positions === 1 ? 'Seat' : 'Seats'}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="rp-job-footer">
                      <span className="rp-job-posted">
                        {job.postedDate ? `Posted ${formatDateDDMMYYYY(job.postedDate)}` : 'Active listing'}
                      </span>

                      <div className="rp-job-actions">
                        {canReferCandidate && !isClosed && (
                          <button
                            type="button"
                            className="rp-btn-soft"
                            onClick={() => openReferralModalForJob(job.id)}
                          >
                            <UserPlus size={14} />
                            <span>Refer for this Role</span>
                          </button>
                        )}

                        {canPostJob && (
                          <>
                            <button
                              type="button"
                              className="rp-icon-btn"
                              title={isClosed ? 'Reopen Job Opening' : 'Close Job Opening'}
                              aria-label={isClosed ? 'Reopen Job Opening' : 'Close Job Opening'}
                              onClick={() =>
                                updateJobOpeningStatus(job.id, isClosed ? 'Active' : 'Closed')
                              }
                            >
                              {isClosed ? <PlayCircle size={16} /> : <PauseCircle size={16} />}
                            </button>

                            <button
                              type="button"
                              className="rp-icon-btn danger"
                              title="Delete Job Opening"
                              aria-label="Delete Job Opening"
                              onClick={() => setJobToDelete(job)}
                            >
                              <Trash2 size={15} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* =====================================================================
          MODAL 1: POST JOB OPENING (HR & CEO)
          ===================================================================== */}
      {showAddJobModal && (
        <div className="modal-overlay" onClick={() => setShowAddJobModal(false)}>
          <div
            className="modal-content rp-modal"
            style={{ maxWidth: '540px' }}
            onClick={e => e.stopPropagation()}
          >
            <div className="rp-modal-header">
              <div className="rp-modal-header-left">
                <span className="rp-modal-icon">
                  <Briefcase size={19} />
                </span>
                <div>
                  <h2 className="rp-modal-title">Post Job Opening</h2>
                  <p className="rp-modal-subtitle">
                    Published openings sync instantly across Web & Mobile Referral Portals
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="rp-modal-close"
                aria-label="Close modal"
                onClick={() => setShowAddJobModal(false)}
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleCreateJob}>
              <div className="rp-modal-body">
                <div className="rp-field">
                  <label>
                    Job Title <span style={{ color: '#EF4444' }}>*</span>
                  </label>
                  <input
                    placeholder="e.g. Senior Sales Executive"
                    value={jobForm.title}
                    onChange={e => setJobForm({ ...jobForm, title: e.target.value })}
                    required
                  />
                </div>

                <div className="rp-form-grid-2">
                  <div className="rp-field">
                    <label>Department</label>
                    <select
                      value={jobForm.department}
                      onChange={e => setJobForm({ ...jobForm, department: e.target.value })}
                    >
                      {departmentOptions.map(dept => (
                        <option key={dept} value={dept}>
                          {dept}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="rp-field">
                    <label>Employment Type</label>
                    <select
                      value={jobForm.type}
                      onChange={e =>
                        setJobForm({ ...jobForm, type: e.target.value as JobOpening['type'] })
                      }
                    >
                      <option value="Full-Time">Full-Time</option>
                      <option value="Part-Time">Part-Time</option>
                      <option value="Contract">Contract</option>
                      <option value="Remote">Remote</option>
                    </select>
                  </div>
                </div>

                <div className="rp-form-grid-2">
                  <div className="rp-field">
                    <label>Location</label>
                    <input
                      placeholder="e.g. Chennai, TN"
                      value={jobForm.location}
                      onChange={e => setJobForm({ ...jobForm, location: e.target.value })}
                    />
                  </div>

                  <div className="rp-field">
                    <label>Salary Range</label>
                    <input
                      placeholder="e.g. ₹6L - ₹10L"
                      value={jobForm.salaryRange}
                      onChange={e => setJobForm({ ...jobForm, salaryRange: e.target.value })}
                    />
                  </div>
                </div>

                <div className="rp-form-grid-2">
                  <div className="rp-field">
                    <label>Experience Required</label>
                    <input
                      placeholder="e.g. 1-3 years"
                      value={jobForm.experience}
                      onChange={e => setJobForm({ ...jobForm, experience: e.target.value })}
                    />
                  </div>

                  <div className="rp-field">
                    <label>Open Positions</label>
                    <input
                      type="number"
                      min={1}
                      max={99}
                      value={jobForm.positions}
                      onChange={e =>
                        setJobForm({ ...jobForm, positions: Math.max(1, Number(e.target.value) || 1) })
                      }
                    />
                  </div>
                </div>

                <div className="rp-field">
                  <label>Role Description</label>
                  <textarea
                    rows={3}
                    placeholder="Key responsibilities, required skills, and team expectations..."
                    value={jobForm.description}
                    onChange={e => setJobForm({ ...jobForm, description: e.target.value })}
                  />
                </div>
              </div>

              <div className="rp-modal-footer">
                <button
                  type="button"
                  className="rp-btn-secondary"
                  style={{ height: '38px' }}
                  onClick={() => setShowAddJobModal(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="rp-btn-primary" style={{ height: '38px' }}>
                  <Briefcase size={15} />
                  Publish Job Opening
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =====================================================================
          MODAL 2: REFER CANDIDATE
          ===================================================================== */}
      {showReferralModal && (
        <div
          className="modal-overlay"
          onClick={() => {
            setReferralError(null);
            setShowReferralModal(false);
          }}
        >
          <div
            className="modal-content rp-modal"
            style={{ maxWidth: '500px' }}
            onClick={e => e.stopPropagation()}
          >
            <div className="rp-modal-header">
              <div className="rp-modal-header-left">
                <span className="rp-modal-icon">
                  <UserPlus size={19} />
                </span>
                <div>
                  <h2 className="rp-modal-title">Refer Candidate</h2>
                  <p className="rp-modal-subtitle">
                    Submitted by {currentUser.name}
                    {currentUser.employeeId ? ` (${currentUser.employeeId})` : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="rp-modal-close"
                aria-label="Close modal"
                onClick={() => {
                  setReferralError(null);
                  setShowReferralModal(false);
                }}
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleReferral}>
              <div className="rp-modal-body">
                {referralError && (
                  <div
                    style={{
                      background: '#FEF2F2',
                      border: '1px solid #FECACA',
                      color: '#B91C1C',
                      padding: '10px 12px',
                      borderRadius: '10px',
                      fontSize: '0.8rem',
                      fontWeight: 600,
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px'
                    }}
                  >
                    <AlertCircle size={16} style={{ flexShrink: 0 }} />
                    <span>{referralError}</span>
                  </div>
                )}

                <div
                  style={{
                    background: '#ECFEFF',
                    border: '1px solid #CFFAFE',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    fontSize: '0.78rem',
                    color: '#0E7490',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px'
                  }}
                >
                  <AlertCircle size={16} style={{ flexShrink: 0 }} />
                  <span>
                    Referrals are routed directly to <strong>HR & CEO</strong> for interview review
                    and onboarding approval.
                  </span>
                </div>

                <div className="rp-field">
                  <label>
                    Candidate Full Name <span style={{ color: '#EF4444' }}>*</span>
                  </label>
                  <input
                    placeholder="e.g. Anandha Kumar"
                    value={referralForm.name}
                    onChange={e => {
                      setReferralError(null);
                      setReferralForm({
                        ...referralForm,
                        name: sanitizeCandidateName(e.target.value)
                      });
                    }}
                    pattern="[A-Za-z\s.'-]+"
                    title="Candidate name must contain letters only."
                    required
                  />
                </div>

                <div className="rp-form-grid-2">
                  <div className="rp-field">
                    <label>
                      Email Address <span style={{ color: '#EF4444' }}>*</span>
                    </label>
                    <input
                      type="email"
                      placeholder="candidate@gmail.com"
                      value={referralForm.email}
                      onChange={e => setReferralForm({ ...referralForm, email: e.target.value })}
                      required
                    />
                  </div>

                  <div className="rp-field">
                    <label>Phone Number (10 digits)</label>
                    <input
                      placeholder="9876543210"
                      inputMode="numeric"
                      maxLength={10}
                      pattern="\d{10}"
                      title="Phone number must be exactly 10 digits."
                      value={referralForm.phone}
                      onChange={e => {
                        setReferralError(null);
                        setReferralForm({
                          ...referralForm,
                          phone: sanitizePhoneNumber(e.target.value)
                        });
                      }}
                    />
                  </div>
                </div>

                <div className="rp-field">
                  <label>
                    Target Job Opening <span style={{ color: '#EF4444' }}>*</span>
                  </label>
                  <select
                    value={referralForm.jobId}
                    onChange={e => setReferralForm({ ...referralForm, jobId: e.target.value })}
                  >
                    {enrichedJobs.length === 0 ? (
                      <option value="JOB-GENERAL">General Referral</option>
                    ) : (
                      enrichedJobs.map(j => (
                        <option key={j.id} value={j.id}>
                          {j.title} ({j.department})
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div className="rp-field">
                  <label>Recommendation Notes</label>
                  <textarea
                    rows={3}
                    placeholder="Briefly highlight the candidate's skills, past experience, or strengths..."
                    value={referralForm.notes}
                    onChange={e => setReferralForm({ ...referralForm, notes: e.target.value })}
                  />
                </div>
              </div>

              <div className="rp-modal-footer">
                <button
                  type="button"
                  className="rp-btn-secondary"
                  style={{ height: '38px' }}
                  onClick={() => {
                    setReferralError(null);
                    setShowReferralModal(false);
                  }}
                >
                  Cancel
                </button>
                <button type="submit" className="rp-btn-primary" style={{ height: '38px' }}>
                  <UserPlus size={15} />
                  Submit Referral
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =====================================================================
          MODAL 3: HR & CEO EXECUTIVE REFERRAL REVIEW
          ===================================================================== */}
      {selectedReferral && (
        <div className="modal-overlay" onClick={() => setSelectedReferral(null)}>
          <div
            className="modal-content rp-modal"
            style={{ maxWidth: '490px' }}
            onClick={e => e.stopPropagation()}
          >
            <div className="rp-modal-header">
              <div className="rp-modal-header-left">
                <span
                  className={`rp-modal-icon ${
                    reviewActionType === 'reject'
                      ? 'danger'
                      : reviewActionType === 'hire'
                      ? 'success'
                      : ''
                  }`}
                >
                  {reviewActionType === 'reject' ? (
                    <X size={19} />
                  ) : reviewActionType === 'hire' ? (
                    <Award size={19} />
                  ) : (
                    <CheckCircle2 size={19} />
                  )}
                </span>
                <div>
                  <h2 className="rp-modal-title">
                    {reviewActionType === 'accept' && 'Accept Candidate Referral'}
                    {reviewActionType === 'reject' && 'Reject Candidate Referral'}
                    {reviewActionType === 'hire' && 'Hire & Onboard Employee'}
                  </h2>
                  <p className="rp-modal-subtitle">
                    Reviewing as {currentUser.name} (
                    {currentUser.role === 'Super Admin' || currentUser.role === 'CEO'
                      ? 'CEO'
                      : 'HR Admin'}
                    )
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="rp-modal-close"
                aria-label="Close modal"
                onClick={() => setSelectedReferral(null)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="rp-modal-body">
              <div
                style={{
                  background: '#F8FAFC',
                  border: '1px solid #E7ECF3',
                  padding: '14px',
                  borderRadius: '12px',
                  fontSize: '0.83rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '5px'
                }}
              >
                <div>
                  <strong>Candidate:</strong> {selectedReferral.name} ({selectedReferral.email})
                </div>
                <div>
                  <strong>Position:</strong> {selectedReferral.jobTitle || 'Open Role'}
                </div>
                {selectedReferral.referrerName && (
                  <div>
                    <strong>Referred By:</strong> {selectedReferral.referrerName}
                    {selectedReferral.referrerEmployeeId
                      ? ` (${selectedReferral.referrerEmployeeId})`
                      : ''}
                  </div>
                )}
                {selectedReferral.notes && (
                  <div style={{ fontStyle: 'italic', color: '#64748B', marginTop: '3px' }}>
                    "{selectedReferral.notes}"
                  </div>
                )}
              </div>

              <div
                style={{
                  fontSize: '0.82rem',
                  color: reviewActionType === 'reject' ? '#B91C1C' : '#334155',
                  lineHeight: 1.5
                }}
              >
                {reviewActionType === 'accept' && (
                  <>
                    Accepting this referral advances <strong>{selectedReferral.name}</strong> to the{' '}
                    <strong>Interview</strong> stage and notifies the referring employee.
                  </>
                )}
                {reviewActionType === 'hire' && (
                  <>
                    Confirming will mark <strong>{selectedReferral.name}</strong> as{' '}
                    <strong>Hired</strong> and create an active employee profile in the directory.
                  </>
                )}
                {reviewActionType === 'reject' && (
                  <>This candidate referral will be marked as rejected in the pipeline.</>
                )}
              </div>

              <div className="rp-field">
                <label>Executive Review Comments</label>
                <textarea
                  rows={2}
                  placeholder="Optional feedback for HR & referring employee..."
                  value={reviewNotes}
                  onChange={e => setReviewNotes(e.target.value)}
                />
              </div>
            </div>

            <div className="rp-modal-footer">
              <button
                type="button"
                className="rp-btn-secondary"
                style={{ height: '38px' }}
                onClick={() => setSelectedReferral(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExecuteReview}
                className="rp-btn-primary"
                style={{
                  height: '38px',
                  background:
                    reviewActionType === 'reject'
                      ? '#DC2626'
                      : reviewActionType === 'hire'
                      ? '#16A34A'
                      : '#0E7490'
                }}
              >
                {reviewActionType === 'accept' && 'Confirm Acceptance'}
                {reviewActionType === 'reject' && 'Confirm Rejection'}
                {reviewActionType === 'hire' && 'Confirm & Onboard'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          MODAL 4: DELETE JOB OPENING CONFIRMATION
          ===================================================================== */}
      {jobToDelete && (
        <div className="modal-overlay" onClick={() => setJobToDelete(null)}>
          <div
            className="modal-content rp-modal"
            style={{ maxWidth: '430px' }}
            onClick={e => e.stopPropagation()}
          >
            <div className="rp-modal-header">
              <div className="rp-modal-header-left">
                <span className="rp-modal-icon danger">
                  <Trash2 size={18} />
                </span>
                <div>
                  <h2 className="rp-modal-title">Delete Job Opening</h2>
                  <p className="rp-modal-subtitle">This removes the listing from Web & Mobile</p>
                </div>
              </div>
              <button
                type="button"
                className="rp-modal-close"
                aria-label="Close modal"
                onClick={() => setJobToDelete(null)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="rp-modal-body">
              <p style={{ margin: 0, fontSize: '0.86rem', color: '#334155', lineHeight: 1.55 }}>
                Are you sure you want to remove <strong>{jobToDelete.title}</strong> (
                {jobToDelete.department}) from company job openings?
              </p>
            </div>

            <div className="rp-modal-footer">
              <button
                type="button"
                className="rp-btn-secondary"
                style={{ height: '38px' }}
                onClick={() => setJobToDelete(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="rp-btn-primary"
                style={{ height: '38px', background: '#DC2626' }}
                onClick={() => {
                  deleteJobOpening(jobToDelete.id);
                  setJobToDelete(null);
                }}
              >
                Delete Opening
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
