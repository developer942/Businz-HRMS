import React, { useState, useEffect, useRef } from 'react';
import { CustomerContact } from '../../types/customer';
import { customerService } from '../../services/customerService';
import { useHRMS } from '../../context/HRMSContext';
import {
  exportCustomersToCsv,
  exportCustomersToExcel,
  fetchAllMatchingCustomers
} from '../../utils/customerExport';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import { SendWhatsAppModal } from './SendWhatsAppModal';
import {
  Search,
  Download,
  ChevronDown,
  FileSpreadsheet,
  FileText,
  Eye,
  Edit3,
  CreditCard,
  Send,
  ShieldCheck,
  ShieldAlert,
  HelpCircle,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  X,
  Users,
  Phone,
  Mail,
  Camera,
  User,
  Building2,
  Loader2,
  Calendar,
  Trash2,
  AlertTriangle,
  CheckCircle2
} from 'lucide-react';

interface CustomerRecordsViewProps {
  refreshTrigger?: number;
  onOpenSendWhatsApp?: (customer: CustomerContact) => void;
  onNavigateToAddCustomer?: () => void;
}

const toLocalIsoDate = (d: Date): string => {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const extractIsoDate = (raw?: string): string => {
  if (!raw) return '';
  const trimmed = raw.trim();
  const isoMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const dmyMatch = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (dmyMatch) return `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) return toLocalIsoDate(parsed);
  return '';
};

const getInitials = (name: string): string => {
  const parts = (name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'C';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

export const CustomerRecordsView: React.FC<CustomerRecordsViewProps> = ({
  refreshTrigger = 0,
  onOpenSendWhatsApp,
  onNavigateToAddCustomer
}) => {
  const { currentUser } = useHRMS();

  // Search & Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const fetchSeqRef = useRef(0);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const [employeeFilter] = useState('');
  const [consentFilter, setConsentFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [dateMode, setDateMode] = useState<'single' | 'range'>('single');
  const [dateMenuOpen, setDateMenuOpen] = useState(false);
  const dateMenuRef = useRef<HTMLDivElement>(null);

  // Pagination (Strictly [5, 10] per design system spec)
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(10);
  const [goToPageInput, setGoToPageInput] = useState('');

  // Data & Loading
  const [customers, setCustomers] = useState<CustomerContact[]>([]);
  const [totalRecords, setTotalRecords] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);

  // Download menu & busy state
  const [downloadMenuOpen, setDownloadMenuOpen] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<'csv' | 'excel' | null>(null);
  const downloadMenuRef = useRef<HTMLDivElement>(null);

  // Row Selection (preserved across pages for accurate export)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedMap, setSelectedMap] = useState<Record<string, CustomerContact>>({});

  // Modals
  const [viewCustomer, setViewCustomer] = useState<CustomerContact | null>(null);
  const [editCustomer, setEditCustomer] = useState<CustomerContact | null>(null);
  const [cardModalImages, setCardModalImages] = useState<{ front?: string; back?: string; activeSide: 'front' | 'back'; customerName?: string; loading?: boolean } | null>(null);
  const cardDetailCacheRef = useRef<Map<string, { front?: string; back?: string }>>(new Map());
  const [sendWhatsAppCustomer, setSendWhatsAppCustomer] = useState<CustomerContact | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<CustomerContact[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Edit form state
  const [editName, setEditName] = useState('');
  const [editCompany, setEditCompany] = useState('');
  const [editDesignation, setEditDesignation] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const companyId = currentUser?.company_id || 'company-a';
  const hasDateFilter = Boolean(dateFrom || dateTo);
  const hasActiveFilter = Boolean(searchQuery.trim() || consentFilter || employeeFilter || hasDateFilter);

  const dateFilterLabel = (() => {
    if (!hasDateFilter) return 'Select Date';
    if (dateFrom && dateFrom === dateTo) return formatDateDDMMYYYY(dateFrom) || dateFrom;
    if (dateFrom && dateTo) {
      return `${formatDateDDMMYYYY(dateFrom) || dateFrom} – ${formatDateDDMMYYYY(dateTo) || dateTo}`;
    }
    if (dateFrom) return `From ${formatDateDDMMYYYY(dateFrom) || dateFrom}`;
    return `Until ${formatDateDDMMYYYY(dateTo) || dateTo}`;
  })();

  const dateFileSuffix = (() => {
    if (dateFrom && dateFrom === dateTo) return dateFrom;
    if (dateFrom && dateTo) return `${dateFrom}_to_${dateTo}`;
    if (dateFrom) return `from_${dateFrom}`;
    if (dateTo) return `until_${dateTo}`;
    return undefined;
  })();

  const applySingleDate = (isoDate: string) => {
    setDateMode('single');
    setDateFrom(isoDate);
    setDateTo(isoDate);
    setPage(1);
    setDateMenuOpen(false);
  };

  const applyDateRange = (fromIso: string, toIso: string) => {
    if (fromIso && toIso && fromIso > toIso) {
      setDateFrom(toIso);
      setDateTo(fromIso);
    } else {
      setDateFrom(fromIso);
      setDateTo(toIso);
    }
    setDateMode(fromIso && fromIso === toIso ? 'single' : 'range');
    setPage(1);
  };

  const clearDateFilter = () => {
    setDateFrom('');
    setDateTo('');
    setPage(1);
    setDateMenuOpen(false);
  };

  const applyDatePreset = (preset: 'today' | 'yesterday' | 'last7' | 'thisMonth') => {
    const now = new Date();
    const today = toLocalIsoDate(now);
    if (preset === 'today') {
      applySingleDate(today);
      return;
    }
    if (preset === 'yesterday') {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      applySingleDate(toLocalIsoDate(y));
      return;
    }
    if (preset === 'last7') {
      const start = new Date(now);
      start.setDate(start.getDate() - 6);
      applyDateRange(toLocalIsoDate(start), today);
      setDateMenuOpen(false);
      return;
    }
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    applyDateRange(toLocalIsoDate(monthStart), today);
    setDateMenuOpen(false);
  };

  // Debounce server-backed search by 250ms; immediately restore full list on clear
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setDebouncedSearchQuery('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearchQuery(trimmed);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const fetchRecords = async (overrideSearch?: string) => {
    const seq = ++fetchSeqRef.current;
    if (fetchAbortRef.current) {
      fetchAbortRef.current.abort();
    }
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    try {
      setLoading(true);
      const res = await customerService.getCustomers({
        search: overrideSearch !== undefined ? overrideSearch : debouncedSearchQuery,
        employeeName: employeeFilter,
        consentStatus: consentFilter,
        collectedFrom: dateFrom,
        collectedTo: dateTo,
        page,
        pageSize,
        companyId,
        signal: controller.signal
      });

      if (seq !== fetchSeqRef.current || controller.signal.aborted) return;

      const list = res.customers || [];
      const total = res.total ?? list.length;
      const computedPages = res.totalPages || Math.max(1, Math.ceil(total / pageSize));

      setCustomers(list);
      setTotalRecords(total);
      setTotalPages(computedPages);
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      console.error('Failed to fetch customers:', err);
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    fetchRecords();
    return () => {
      if (fetchAbortRef.current) {
        fetchAbortRef.current.abort();
      }
    };
  }, [debouncedSearchQuery, employeeFilter, consentFilter, dateFrom, dateTo, page, pageSize, refreshTrigger]);

  // Close Download & Date Filter dropdowns on click outside / Escape
  useEffect(() => {
    if (!downloadMenuOpen && !dateMenuOpen) return;
    const handleOutside = (event: MouseEvent | TouchEvent) => {
      if (downloadMenuOpen && downloadMenuRef.current && !downloadMenuRef.current.contains(event.target as Node)) {
        setDownloadMenuOpen(false);
      }
      if (dateMenuOpen && dateMenuRef.current && !dateMenuRef.current.contains(event.target as Node)) {
        setDateMenuOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDownloadMenuOpen(false);
        setDateMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [downloadMenuOpen, dateMenuOpen]);

  // Checkbox Selection
  const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.checked) {
      const nextIds = new Set(selectedIds);
      const nextMap = { ...selectedMap };
      for (const c of customers) {
        nextIds.add(c.id);
        nextMap[c.id] = c;
      }
      setSelectedIds(nextIds);
      setSelectedMap(nextMap);
    } else {
      const nextIds = new Set(selectedIds);
      const nextMap = { ...selectedMap };
      for (const c of customers) {
        nextIds.delete(c.id);
        delete nextMap[c.id];
      }
      setSelectedIds(nextIds);
      setSelectedMap(nextMap);
    }
  };

  const handleSelectRow = (contact: CustomerContact) => {
    const nextIds = new Set(selectedIds);
    const nextMap = { ...selectedMap };
    if (nextIds.has(contact.id)) {
      nextIds.delete(contact.id);
      delete nextMap[contact.id];
    } else {
      nextIds.add(contact.id);
      nextMap[contact.id] = contact;
    }
    setSelectedIds(nextIds);
    setSelectedMap(nextMap);
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
    setSelectedMap({});
  };

  const getSelectedContacts = (): CustomerContact[] => {
    const ordered: CustomerContact[] = [];
    const seen = new Set<string>();
    for (const c of customers) {
      if (selectedIds.has(c.id)) {
        ordered.push(c);
        seen.add(c.id);
      }
    }
    for (const id of selectedIds) {
      if (!seen.has(id) && selectedMap[id]) {
        ordered.push(selectedMap[id]);
      }
    }
    return ordered;
  };

  // Unified CSV & Excel Download (All Matching Contacts or Selected Contacts)
  const handleDownload = async (format: 'csv' | 'excel', scope: 'all' | 'selected') => {
    setDownloadMenuOpen(false);
    if (exportingFormat) return;

    try {
      setExportingFormat(format);
      let listToExport: CustomerContact[];
      let prefix = 'BUSINZ_Contact_Data';

      if (scope === 'selected') {
        listToExport = getSelectedContacts();
        prefix = 'BUSINZ_Selected_Contacts';
      } else if (totalRecords <= customers.length && page === 1 && customers.length > 0) {
        listToExport = customers;
      } else {
        listToExport = await fetchAllMatchingCustomers({
          search: searchQuery,
          employeeName: employeeFilter,
          consentStatus: consentFilter,
          collectedFrom: dateFrom,
          collectedTo: dateTo,
          companyId
        });
      }

      if (listToExport.length === 0) {
        alert('No contact records available to download for the selected filter.');
        return;
      }

      const suffix = scope === 'selected' ? undefined : dateFileSuffix;
      if (format === 'csv') {
        exportCustomersToCsv(listToExport, prefix, suffix);
      } else {
        await exportCustomersToExcel(listToExport, prefix, suffix);
      }
    } catch (err: any) {
      alert(`Failed to download contacts: ${err?.message || 'Unknown error'}`);
    } finally {
      setExportingFormat(null);
    }
  };

  const handleDownloadSingle = async (contact: CustomerContact, format: 'csv' | 'excel') => {
    const safePrefix = `BUSINZ_Contact_${contact.customerId || contact.customerName}`;
    if (format === 'csv') {
      exportCustomersToCsv([contact], safePrefix);
    } else {
      await exportCustomersToExcel([contact], safePrefix);
    }
  };

  // Start Edit Customer
  const openEditModal = (c: CustomerContact) => {
    setEditCustomer(c);
    setEditName(c.customerName);
    setEditCompany(c.companyName || '');
    setEditDesignation(c.designation || '');
    setEditPhone(c.contactNumber);
    setEditEmail(c.email || '');
    setEditAddress(c.address || '');
  };

  const resolveCustomerCards = async (c: CustomerContact): Promise<{ front?: string; back?: string }> => {
    const cached = cardDetailCacheRef.current.get(c.id);
    if (cached) return cached;
    const hasInlineFront = Boolean(c.visitingCardUrl);
    const hasInlineBack = Boolean(c.visitingCardBackUrl);
    const needsFetch = (Boolean(c.hasVisitingCard) && !hasInlineFront) || (Boolean(c.hasVisitingCardBack) && !hasInlineBack);
    if (!needsFetch) {
      return { front: c.visitingCardUrl || undefined, back: c.visitingCardBackUrl || undefined };
    }
    const full = await customerService.getCustomerById(c.id, c.companyId || currentUser?.company_id || 'company-a');
    const resolved = {
      front: full?.visitingCardUrl || c.visitingCardUrl || undefined,
      back: full?.visitingCardBackUrl || c.visitingCardBackUrl || undefined,
    };
    cardDetailCacheRef.current.set(c.id, resolved);
    return resolved;
  };

  const openViewCustomerModal = (c: CustomerContact) => {
    const cached = cardDetailCacheRef.current.get(c.id);
    const initialCustomer = cached
      ? { ...c, visitingCardUrl: cached.front || c.visitingCardUrl, visitingCardBackUrl: cached.back || c.visitingCardBackUrl }
      : c;
    setViewCustomer(initialCustomer);
    const needsFetch =
      (Boolean(c.hasVisitingCard) && !initialCustomer.visitingCardUrl) ||
      (Boolean(c.hasVisitingCardBack) && !initialCustomer.visitingCardBackUrl);
    if (needsFetch) {
      void resolveCustomerCards(c).then((cards) => {
        setViewCustomer((prev) =>
          prev && prev.id === c.id
            ? { ...prev, visitingCardUrl: cards.front || prev.visitingCardUrl, visitingCardBackUrl: cards.back || prev.visitingCardBackUrl }
            : prev
        );
      });
    }
  };

  const openCardPreviewModal = (c: CustomerContact) => {
    const cached = cardDetailCacheRef.current.get(c.id);
    const front = cached?.front || c.visitingCardUrl || undefined;
    const back = cached?.back || c.visitingCardBackUrl || undefined;
    const needsFetch = (Boolean(c.hasVisitingCard) && !front) || (Boolean(c.hasVisitingCardBack) && !back);
    setCardModalImages({
      front,
      back,
      activeSide: front || c.hasVisitingCard ? 'front' : 'back',
      customerName: c.customerName,
      loading: needsFetch && !front && !back,
    });
    if (needsFetch) {
      void resolveCustomerCards(c).then((cards) => {
        setCardModalImages((prev) =>
          prev && prev.customerName === c.customerName
            ? {
                front: cards.front,
                back: cards.back,
                activeSide: cards.front ? 'front' : 'back',
                customerName: c.customerName,
                loading: false,
              }
            : prev
        );
      });
    }
  };

  const handleSaveEdit = async () => {
    if (!editCustomer) return;
    try {
      setSavingEdit(true);
      await customerService.saveCustomer({
        id: editCustomer.id,
        customerId: editCustomer.customerId,
        companyId: editCustomer.companyId,
        customerName: editName.trim(),
        companyName: editCompany.trim() || undefined,
        designation: editDesignation.trim() || undefined,
        contactNumber: editPhone.trim(),
        email: editEmail.trim() || undefined,
        address: editAddress.trim() || undefined,
        alternateContactNumber: editCustomer.alternateContactNumber,
        website: editCustomer.website,
        ...(editCustomer.visitingCardUrl !== undefined ? { visitingCardUrl: editCustomer.visitingCardUrl } : {}),
        ...(editCustomer.visitingCardBackUrl !== undefined ? { visitingCardBackUrl: editCustomer.visitingCardBackUrl } : {}),
        additionalContactDetails: editCustomer.additionalContactDetails,
        collectedById: editCustomer.collectedById,
        collectedByName: editCustomer.collectedByName,
        collectedDate: editCustomer.collectedDate,
        consentStatus:
          !editCustomer.consentStatus || editCustomer.consentStatus === 'Unknown'
            ? 'Opted In'
            : editCustomer.consentStatus
      });
      setEditCustomer(null);
      fetchRecords();
    } catch (err: any) {
      alert(`Error updating customer: ${err.message}`);
    } finally {
      setSavingEdit(false);
    }
  };

  // Delete authorization (matches backend RBAC + collector ownership rules)
  const canDeleteAnyContact = (() => {
    const role = (currentUser?.role || '').trim();
    const designation = (currentUser?.designation || '').trim().toLowerCase();
    const department = (currentUser?.department || '').trim().toLowerCase();
    if (
      [
        'Super Admin',
        'CEO',
        'Admin',
        'HR',
        'HR Manager',
        'HR Admin',
        'Manager',
        'Department Manager',
        'Department Head',
        'Team Leader',
        'Accounts',
        'Finance Manager',
        'Management',
        'ERP Administrator'
      ].includes(role)
    ) {
      return true;
    }
    if (
      designation.includes('ceo') ||
      designation.includes('managing director') ||
      designation.includes('accounts') ||
      designation.includes('finance') ||
      department.includes('accounts') ||
      department.includes('finance')
    ) {
      return true;
    }
    return false;
  })();

  const canDeleteContact = (contact: CustomerContact): boolean => {
    if (canDeleteAnyContact) return true;
    const userId = currentUser?.id?.trim();
    const userName = currentUser?.name?.trim().toLowerCase();
    if (userId && contact.collectedById && contact.collectedById === userId) {
      return true;
    }
    if (userName && contact.collectedByName && contact.collectedByName.trim().toLowerCase() === userName) {
      return true;
    }
    return false;
  };

  const openDeleteConfirm = (targets: CustomerContact[]) => {
    const deletable = targets.filter(canDeleteContact);
    if (deletable.length === 0) {
      setFeedbackBanner({
        type: 'error',
        text: 'You can only delete contacts you collected. Contact HR or Admin to remove other contacts.'
      });
      return;
    }
    setDeleteError(null);
    setDeleteTargets(deletable);
  };

  const confirmDeleteContacts = async () => {
    if (!deleteTargets || deleteTargets.length === 0 || deleting) return;
    try {
      setDeleting(true);
      setDeleteError(null);

      let removedIds: string[] = [];
      if (deleteTargets.length === 1) {
        const target = deleteTargets[0];
        const res = await customerService.deleteCustomer(target.id || target.customerId, companyId);
        removedIds = [target.id, res.id].filter(Boolean);
      } else {
        const ids = deleteTargets.map(c => c.id || c.customerId).filter(Boolean);
        const res = await customerService.deleteCustomers(ids, companyId);
        removedIds = Array.from(new Set([...ids, ...(res.deletedIds || [])]));
      }

      const removedSet = new Set(removedIds);
      setSelectedIds(prev => {
        const next = new Set(prev);
        for (const id of removedSet) next.delete(id);
        return next;
      });
      setSelectedMap(prev => {
        const next = { ...prev };
        for (const id of removedSet) delete next[id];
        return next;
      });

      if (viewCustomer && removedSet.has(viewCustomer.id)) {
        setViewCustomer(null);
      }
      if (editCustomer && removedSet.has(editCustomer.id)) {
        setEditCustomer(null);
      }

      const count = deleteTargets.length;
      const singleName = deleteTargets[0]?.customerName;
      setDeleteTargets(null);
      setFeedbackBanner({
        type: 'success',
        text:
          count === 1
            ? `Deleted contact "${singleName || 'Contact'}" successfully.`
            : `Deleted ${count} contacts successfully.`
      });

      const remainingOnPage = customers.filter(c => !removedSet.has(c.id)).length;
      if (remainingOnPage === 0 && page > 1) {
        setPage(prev => Math.max(1, prev - 1));
      } else {
        await fetchRecords();
      }
    } catch (err: any) {
      setDeleteError(err?.message || 'Failed to delete contact. Please try again.');
    } finally {
      setDeleting(false);
    }
  };

  useEffect(() => {
    if (!feedbackBanner) return;
    const timer = window.setTimeout(() => setFeedbackBanner(null), 4500);
    return () => window.clearTimeout(timer);
  }, [feedbackBanner]);

  useEffect(() => {
    if (!deleteTargets) return;
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !deleting) {
        setDeleteTargets(null);
        setDeleteError(null);
      }
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [deleteTargets, deleting]);

  // Consent badge render
  const renderConsentBadge = (status: string) => {
    switch (status) {
      case 'Opted In':
        return (
          <span className="customer-status-pill opted-in">
            <ShieldCheck size={12} /> Opted In
          </span>
        );
      case 'Not Opted In':
        return (
          <span className="customer-status-pill opted-out">
            <ShieldAlert size={12} /> Not Opted In
          </span>
        );
      default:
        return (
          <span className="customer-status-pill unknown">
            <HelpCircle size={12} /> Unknown
          </span>
        );
    }
  };

  // Message status badge
  const renderMessageStatusBadge = (status?: string) => {
    if (!status) {
      return <span className="customer-wa-none">WA: None</span>;
    }
    const colors: Record<string, { bg: string; text: string }> = {
      read: { bg: '#DBEAFE', text: '#1D4ED8' },
      delivered: { bg: '#DCFCE7', text: '#15803D' },
      sent: { bg: '#ECFEFF', text: '#0E7490' },
      accepted: { bg: '#F3E8FF', text: '#6D28D9' },
      queued: { bg: '#FEF3C7', text: '#B45309' },
      failed: { bg: '#FEE2E2', text: '#B91C1C' }
    };
    const c = colors[status.toLowerCase()] || { bg: '#F1F5F9', text: '#475569' };
    return (
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          padding: '2px 8px',
          borderRadius: '9999px',
          backgroundColor: c.bg,
          color: c.text,
          fontSize: '0.7rem',
          fontWeight: 600,
          textTransform: 'capitalize',
          whiteSpace: 'nowrap'
        }}
      >
        WA: {status}
      </span>
    );
  };

  const isAllSelected = customers.length > 0 && customers.every(c => selectedIds.has(c.id));
  const selectedContacts = getSelectedContacts();
  const deletableSelectedContacts = selectedContacts.filter(canDeleteContact);

  return (
    <div className="customer-directory-container" style={{ display: 'flex', flexDirection: 'column', gap: '16px', position: 'relative' }}>
      {feedbackBanner && (
        <div
          role="status"
          data-testid="contact-feedback-banner"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            padding: '12px 16px',
            borderRadius: '12px',
            backgroundColor: feedbackBanner.type === 'success' ? '#DCFCE7' : '#FEE2E2',
            border: `1px solid ${feedbackBanner.type === 'success' ? '#86EFAC' : '#FECACA'}`,
            color: feedbackBanner.type === 'success' ? '#166534' : '#991B1B',
            fontSize: '0.86rem',
            fontWeight: 600
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
            {feedbackBanner.type === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
            <span>{feedbackBanner.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setFeedbackBanner(null)}
            aria-label="Dismiss notification"
            style={{
              background: 'transparent',
              border: 'none',
              color: 'inherit',
              cursor: 'pointer',
              display: 'inline-flex',
              padding: '2px'
            }}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Unified Table & Directory Card */}
      <div className="customer-unified-table-card">
        {/* Clean Toolbar: Search, Consent Filter, Total Contacts, Download (CSV / Excel), Scan/Add Card */}
        <div className="customer-card-toolbar">
          <div className="customer-toolbar-left">
            <div className="customer-search-wrap" style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <Search
                size={16}
                className="customer-search-icon"
                style={{ position: 'absolute', left: '13px', color: '#64748B', pointerEvents: 'none', zIndex: 1 }}
              />
              <input
                type="text"
                placeholder="Search by Name, Company, Phone, ID..."
                value={searchQuery}
                onChange={e => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                className="customer-search-input"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setPage(1);
                  }}
                  className="customer-search-clear"
                  title="Clear search"
                  aria-label="Clear search"
                >
                  <X size={14} />
                </button>
              )}
            </div>

            {/* Consent Filter */}
            <select
              value={consentFilter}
              onChange={e => {
                setConsentFilter(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by consent status"
              className="customer-filter-select"
            >
              <option value="">All Consent Status</option>
              <option value="Opted In">Opted In</option>
              <option value="Not Opted In">Not Opted In</option>
            </select>

            {/* Date Filter Popover (Single Date, Date Range & Quick Presets) */}
            <div ref={dateMenuRef} className="customer-date-dropdown-wrap">
              <button
                type="button"
                onClick={() => setDateMenuOpen(prev => !prev)}
                className={`customer-date-trigger ${hasDateFilter ? 'has-date' : ''} ${dateMenuOpen ? 'open' : ''}`}
                aria-haspopup="dialog"
                aria-expanded={dateMenuOpen}
                title="Filter & download contacts by selected date"
                data-testid="contact-date-filter-trigger"
              >
                <Calendar size={14} className="customer-date-trigger-icon" />
                <span className="customer-date-trigger-label">{dateFilterLabel}</span>
                {hasDateFilter ? (
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={e => {
                      e.stopPropagation();
                      clearDateFilter();
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        clearDateFilter();
                      }
                    }}
                    aria-label="Clear date filter"
                    title="Clear date filter"
                    className="customer-date-inline-clear"
                  >
                    <X size={13} />
                  </span>
                ) : (
                  <ChevronDown size={13} />
                )}
              </button>

              {dateMenuOpen && (
                <div className="customer-date-popover" role="dialog" aria-label="Filter contacts by date" data-testid="contact-date-filter-popover">
                  <div className="customer-date-popover-header">
                    <span>Filter by Collected Date</span>
                    {hasDateFilter && (
                      <button type="button" onClick={clearDateFilter} className="customer-date-reset-link">
                        Reset
                      </button>
                    )}
                  </div>

                  {/* Quick Presets */}
                  <div className="customer-date-presets">
                    <button type="button" onClick={() => applyDatePreset('today')} className="customer-date-preset-btn">
                      Today
                    </button>
                    <button type="button" onClick={() => applyDatePreset('yesterday')} className="customer-date-preset-btn">
                      Yesterday
                    </button>
                    <button type="button" onClick={() => applyDatePreset('last7')} className="customer-date-preset-btn">
                      Last 7 Days
                    </button>
                    <button type="button" onClick={() => applyDatePreset('thisMonth')} className="customer-date-preset-btn">
                      This Month
                    </button>
                  </div>

                  {/* Single Date vs Range Mode */}
                  <div className="customer-date-mode-tabs">
                    <button
                      type="button"
                      onClick={() => setDateMode('single')}
                      className={`customer-date-mode-tab ${dateMode === 'single' ? 'active' : ''}`}
                    >
                      Single Date
                    </button>
                    <button
                      type="button"
                      onClick={() => setDateMode('range')}
                      className={`customer-date-mode-tab ${dateMode === 'range' ? 'active' : ''}`}
                    >
                      Date Range
                    </button>
                  </div>

                  {dateMode === 'single' ? (
                    <div className="customer-date-field-block">
                      <label htmlFor="contact-single-date-input">Select Date</label>
                      <input
                        id="contact-single-date-input"
                        type="date"
                        value={dateFrom || ''}
                        onChange={e => {
                          const val = e.target.value;
                          if (val) applySingleDate(val);
                          else clearDateFilter();
                        }}
                        className="customer-date-input"
                        data-testid="contact-single-date-input"
                      />
                    </div>
                  ) : (
                    <div className="customer-date-range-grid">
                      <div className="customer-date-field-block">
                        <label htmlFor="contact-date-from-input">From Date</label>
                        <input
                          id="contact-date-from-input"
                          type="date"
                          value={dateFrom || ''}
                          onChange={e => applyDateRange(e.target.value, dateTo)}
                          className="customer-date-input"
                          data-testid="contact-date-from-input"
                        />
                      </div>
                      <div className="customer-date-field-block">
                        <label htmlFor="contact-date-to-input">To Date</label>
                        <input
                          id="contact-date-to-input"
                          type="date"
                          value={dateTo || ''}
                          onChange={e => applyDateRange(dateFrom, e.target.value)}
                          className="customer-date-input"
                          data-testid="contact-date-to-input"
                        />
                      </div>
                    </div>
                  )}

                  {hasDateFilter && (
                    <div className="customer-date-popover-footer">
                      <button
                        type="button"
                        disabled={Boolean(exportingFormat) || totalRecords === 0}
                        onClick={() => {
                          setDateMenuOpen(false);
                          void handleDownload('csv', 'all');
                        }}
                        className="customer-date-download-btn csv"
                      >
                        <FileText size={13} /> CSV
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(exportingFormat) || totalRecords === 0}
                        onClick={() => {
                          setDateMenuOpen(false);
                          void handleDownload('excel', 'all');
                        }}
                        className="customer-date-download-btn excel"
                      >
                        <FileSpreadsheet size={13} /> Excel
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="customer-toolbar-right">
            <div className="customer-count-pill">
              <Users size={14} color="#0E7490" />
              <span>
                {totalRecords} {totalRecords === 1 ? 'Contact' : 'Contacts'}
              </span>
            </div>

            {/* Download Dropdown (Excel .xlsx & CSV .csv) */}
            <div ref={downloadMenuRef} className="customer-download-dropdown-wrap">
              <button
                type="button"
                onClick={() => setDownloadMenuOpen(prev => !prev)}
                disabled={Boolean(exportingFormat) || totalRecords === 0}
                className={`customer-btn-secondary customer-export-btn ${downloadMenuOpen ? 'active' : ''}`}
                title="Download Contacts (CSV / Excel)"
                aria-label="Download Contacts"
                aria-haspopup="menu"
                aria-expanded={downloadMenuOpen}
                data-testid="contact-download-trigger"
              >
                {exportingFormat ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <Download size={15} color="#0E7490" />
                )}
                <span className="customer-export-btn-label">
                  {exportingFormat ? 'Downloading...' : 'Download'}
                </span>
                <ChevronDown size={14} className="customer-export-btn-chevron" />
              </button>

              {downloadMenuOpen && (
                <div className="customer-download-menu" role="menu" data-testid="contact-download-menu">
                  <div className="customer-download-section-label">
                    {hasDateFilter
                      ? `Date: ${dateFilterLabel} (${totalRecords})`
                      : hasActiveFilter
                        ? `Filtered Contacts (${totalRecords})`
                        : `All Contacts (${totalRecords})`}
                  </div>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleDownload('excel', 'all')}
                    className="customer-download-item excel"
                    data-testid="contact-download-excel"
                  >
                    <span className="customer-download-item-icon excel">
                      <FileSpreadsheet size={15} />
                    </span>
                    <span className="customer-download-item-text">
                      <strong>Download Excel</strong>
                      <small>.xlsx spreadsheet</small>
                    </span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleDownload('csv', 'all')}
                    className="customer-download-item csv"
                    data-testid="contact-download-csv"
                  >
                    <span className="customer-download-item-icon csv">
                      <FileText size={15} />
                    </span>
                    <span className="customer-download-item-text">
                      <strong>Download CSV</strong>
                      <small>.csv UTF-8 data</small>
                    </span>
                  </button>

                  {selectedIds.size > 0 && (
                    <>
                      <div className="customer-download-divider" />
                      <div className="customer-download-section-label">
                        Selected Only ({selectedIds.size})
                      </div>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => void handleDownload('excel', 'selected')}
                        className="customer-download-item excel"
                        data-testid="contact-download-selected-excel"
                      >
                        <span className="customer-download-item-icon excel">
                          <FileSpreadsheet size={15} />
                        </span>
                        <span className="customer-download-item-text">
                          <strong>Selected as Excel</strong>
                          <small>{selectedIds.size} selected • .xlsx</small>
                        </span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => void handleDownload('csv', 'selected')}
                        className="customer-download-item csv"
                        data-testid="contact-download-selected-csv"
                      >
                        <span className="customer-download-item-icon csv">
                          <FileText size={15} />
                        </span>
                        <span className="customer-download-item-text">
                          <strong>Selected as CSV</strong>
                          <small>{selectedIds.size} selected • .csv</small>
                        </span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {onNavigateToAddCustomer && (
              <button
                type="button"
                onClick={onNavigateToAddCustomer}
                className="customer-btn-primary customer-scan-cta-btn"
              >
                <Camera size={15} />
                <span>Scan / Add Card</span>
              </button>
            )}
          </div>
        </div>

        {/* Active Selected Date Strip — One-Click Download CSV / Excel for Selected Date(s) */}
        {hasDateFilter && (
          <div className="customer-selected-date-bar" data-testid="contact-selected-date-bar">
            <div className="customer-selected-date-info">
              <Calendar size={15} color="#0E7490" style={{ flexShrink: 0 }} />
              <span>
                Selected Date: <strong>{dateFilterLabel}</strong>
              </span>
              <span className="customer-selected-date-count">
                {totalRecords} {totalRecords === 1 ? 'Contact' : 'Contacts'}
              </span>
            </div>

            <div className="customer-selected-date-actions">
              <button
                type="button"
                onClick={() => void handleDownload('csv', 'all')}
                disabled={Boolean(exportingFormat) || totalRecords === 0}
                className="customer-date-bar-btn csv"
                data-testid="contact-date-bar-csv"
              >
                <FileText size={13} />
                <span>Download CSV</span>
              </button>
              <button
                type="button"
                onClick={() => void handleDownload('excel', 'all')}
                disabled={Boolean(exportingFormat) || totalRecords === 0}
                className="customer-date-bar-btn excel"
                data-testid="contact-date-bar-excel"
              >
                <FileSpreadsheet size={13} />
                <span>Download Excel</span>
              </button>
              <button
                type="button"
                onClick={clearDateFilter}
                className="customer-date-bar-clear"
                data-testid="contact-date-bar-clear"
              >
                <X size={13} />
                <span>Clear</span>
              </button>
            </div>
          </div>
        )}

        {/* Desktop Professional 7-Column Table (>= 768px) — Balanced, Unclipped & Scannable */}
        <div className="customer-desktop-table">
          <table className="customer-records-table" data-testid="contact-records-table">
            <thead>
              <tr>
                <th className="col-check">
                  <input
                    type="checkbox"
                    checked={isAllSelected}
                    onChange={handleSelectAll}
                    aria-label="Select all contacts on page"
                    style={{ accentColor: '#0E7490', cursor: 'pointer', width: '16px', height: '16px', display: 'block' }}
                  />
                </th>
                <th className="col-contact">Contact</th>
                <th className="col-company">Company</th>
                <th className="col-contact-info">Contact Info</th>
                <th className="col-collected">Collected By</th>
                <th className="col-status">Status</th>
                <th className="col-actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={7} style={{ padding: '48px 20px', textAlign: 'center', color: '#64748B' }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontWeight: 500 }}>
                      <Loader2 size={16} className="animate-spin" color="#0E7490" />
                      <span>Loading contact records...</span>
                    </div>
                  </td>
                </tr>
              ) : customers.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: '56px 20px', textAlign: 'center', color: '#64748B' }}>
                    <div style={{ fontSize: '0.96rem', fontWeight: 700, color: '#1E293B', marginBottom: '4px' }}>
                      No Contact Records Found
                    </div>
                    <div style={{ fontSize: '0.84rem' }}>
                      Try adjusting your search filters or click &ldquo;Scan / Add Card&rdquo; to add a contact.
                    </div>
                  </td>
                </tr>
              ) : (
                customers.map(c => {
                  const isSelected = selectedIds.has(c.id);
                  return (
                    <tr
                      key={c.id}
                      className={`customer-table-row ${isSelected ? 'selected' : ''}`}
                      data-testid={`contact-row-${c.customerId}`}
                    >
                      <td className="col-check">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleSelectRow(c)}
                          aria-label={`Select ${c.customerName}`}
                          style={{ accentColor: '#0E7490', cursor: 'pointer', width: '16px', height: '16px', display: 'block' }}
                        />
                      </td>

                      {/* Contact: Avatar + Name + ID Pill + Designation */}
                      <td className="col-contact">
                        <div className="customer-identity-cell">
                          <div className="customer-avatar" aria-hidden="true">
                            {getInitials(c.customerName)}
                          </div>
                          <div className="customer-identity-meta">
                            <div className="customer-identity-top">
                              <span className="customer-name-text" title={c.customerName}>
                                {c.customerName}
                              </span>
                            </div>
                            <div className="customer-identity-bottom">
                              <span className="customer-id-pill">{c.customerId}</span>
                              {c.designation && (
                                <span className="customer-designation-text" title={c.designation}>
                                  {c.designation}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Company */}
                      <td className="col-company">
                        {c.companyName ? (
                          <div className="customer-company-cell" title={c.companyName}>
                            <Building2 size={13} className="customer-cell-icon" />
                            <span>{c.companyName}</span>
                          </div>
                        ) : (
                          <span className="customer-muted-dash">—</span>
                        )}
                      </td>

                      {/* Contact Info: Phone + Single-Line Truncated Email */}
                      <td className="col-contact-info">
                        <div className="customer-info-stack">
                          <div className="customer-phone-line">
                            <Phone size={12} color="#0E7490" style={{ flexShrink: 0 }} />
                            <span>{c.contactNumber}</span>
                          </div>
                          {c.email ? (
                            <div className="customer-email-line" title={c.email}>
                              <Mail size={12} color="#94A3B8" style={{ flexShrink: 0 }} />
                              <span className="customer-email-text">{c.email}</span>
                            </div>
                          ) : (
                            <div className="customer-email-empty">No email</div>
                          )}
                        </div>
                      </td>

                      {/* Collected By + Clickable Date (Click any date to filter & download) */}
                      <td className="col-collected">
                        <div className="customer-collected-stack">
                          <span className="customer-collector-name" title={c.collectedByName}>
                            {c.collectedByName || '—'}
                          </span>
                          {(() => {
                            const isoDay = extractIsoDate(c.collectedDate);
                            const label = formatDateDDMMYYYY(c.collectedDate) || c.collectedDate || '—';
                            const isActiveDate = Boolean(isoDay && dateFrom === isoDay && dateTo === isoDay);
                            return isoDay ? (
                              <button
                                type="button"
                                onClick={() => applySingleDate(isoDay)}
                                className={`customer-collected-date-btn ${isActiveDate ? 'active' : ''}`}
                                title={`Click to select ${label} and download contacts for this date`}
                                data-testid={`contact-row-date-${c.customerId}`}
                              >
                                <Calendar size={11} />
                                <span>{label}</span>
                              </button>
                            ) : (
                              <span className="customer-collected-date">{label}</span>
                            );
                          })()}
                        </div>
                      </td>

                      {/* Status: Consent + WhatsApp Delivery */}
                      <td className="col-status">
                        <div className="customer-status-stack">
                          {renderConsentBadge(c.consentStatus)}
                          {renderMessageStatusBadge(c.lastMessageStatus)}
                        </div>
                      </td>

                      {/* Actions */}
                      <td className="col-actions">
                        <div className="customer-row-actions">
                          <button
                            type="button"
                            onClick={() => openViewCustomerModal(c)}
                            title="View Contact Details"
                            className="customer-row-btn"
                          >
                            <Eye size={13} />
                            <span>View</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => openEditModal(c)}
                            title="Edit Contact"
                            className="customer-row-btn"
                          >
                            <Edit3 size={13} />
                            <span>Edit</span>
                          </button>

                          {(c.visitingCardUrl || c.visitingCardBackUrl || c.hasVisitingCard || c.hasVisitingCardBack) && (
                            <button
                              type="button"
                              onClick={() => openCardPreviewModal(c)}
                              title={(c.visitingCardBackUrl || c.hasVisitingCardBack) ? 'View Visiting Card (Front & Back)' : 'View Visiting Card'}
                              className="customer-row-btn is-card"
                            >
                              <CreditCard size={13} />
                              <span>Card</span>
                            </button>
                          )}

                          {canDeleteContact(c) && (
                            <button
                              type="button"
                              onClick={() => openDeleteConfirm([c])}
                              title="Delete Contact"
                              aria-label={`Delete ${c.customerName}`}
                              className="customer-row-btn is-danger"
                              data-testid={`contact-row-delete-${c.customerId}`}
                            >
                              <Trash2 size={13} />
                              <span>Delete</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Native Contact Card List (< 768px) */}
        <div className="customer-mobile-list">
          {loading ? (
            <div style={{ padding: '32px 16px', textAlign: 'center', color: '#64748B', fontSize: '0.88rem' }}>
              Loading contact records...
            </div>
          ) : customers.length === 0 ? (
            <div style={{ padding: '36px 16px', textAlign: 'center', color: '#64748B' }}>
              <div style={{ fontSize: '0.95rem', fontWeight: 700, color: '#1E293B', marginBottom: '4px' }}>
                No Contact Records Found
              </div>
              <div style={{ fontSize: '0.8rem', lineHeight: 1.45 }}>
                Try adjusting your search filters or tap &ldquo;Scan / Add Card&rdquo; to add a contact.
              </div>
            </div>
          ) : (
            customers.map(c => {
              const isSelected = selectedIds.has(c.id);
              return (
                <div
                  key={c.id}
                  className={`customer-mobile-card ${isSelected ? 'selected' : ''}`}
                >
                  <div className="customer-mobile-card-top">
                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '8px',
                        cursor: 'pointer',
                        minHeight: '28px'
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => handleSelectRow(c)}
                        style={{ accentColor: '#0E7490', cursor: 'pointer', width: '17px', height: '17px', margin: 0 }}
                      />
                      <span className="customer-mobile-id">{c.customerId}</span>
                    </label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                      {renderConsentBadge(c.consentStatus)}
                      {c.lastMessageStatus && renderMessageStatusBadge(c.lastMessageStatus)}
                    </div>
                  </div>

                  <div className="customer-mobile-card-body">
                    <div className="customer-mobile-name">{c.customerName}</div>
                    {(c.companyName || c.designation) && (
                      <div className="customer-mobile-sub">
                        {c.companyName ? c.companyName : ''}
                        {c.companyName && c.designation ? ' • ' : ''}
                        {c.designation ? c.designation : ''}
                      </div>
                    )}

                    <div className="customer-mobile-contact-row">
                      <div className="customer-mobile-contact-item">
                        <Phone size={13} color="#0E7490" style={{ flexShrink: 0 }} />
                        <span style={{ fontWeight: 600, color: '#0F172A' }}>{c.contactNumber}</span>
                      </div>
                      {c.email && (
                        <div className="customer-mobile-contact-item">
                          <Mail size={13} color="#64748B" style={{ flexShrink: 0 }} />
                          <span style={{ color: '#475569', overflowWrap: 'anywhere' }}>{c.email}</span>
                        </div>
                      )}
                    </div>

                    <div className="customer-mobile-meta-row">
                      <span>By: {c.collectedByName}</span>
                      {(() => {
                        const isoDay = extractIsoDate(c.collectedDate);
                        const label = formatDateDDMMYYYY(c.collectedDate) || c.collectedDate;
                        return isoDay ? (
                          <button
                            type="button"
                            onClick={() => applySingleDate(isoDay)}
                            className={`customer-collected-date-btn ${dateFrom === isoDay && dateTo === isoDay ? 'active' : ''}`}
                            title={`Filter by ${label}`}
                          >
                            <Calendar size={11} />
                            <span>{label}</span>
                          </button>
                        ) : (
                          <span>{label}</span>
                        );
                      })()}
                    </div>
                  </div>

                  <div className="customer-mobile-card-actions">
                    <button
                      type="button"
                      onClick={() => openViewCustomerModal(c)}
                      className="customer-mobile-action-btn"
                      title="View Details"
                    >
                      <Eye size={14} />
                      <span>View</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(c)}
                      className="customer-mobile-action-btn"
                      title="Edit Contact"
                    >
                      <Edit3 size={14} />
                      <span>Edit</span>
                    </button>
                    {(c.visitingCardUrl || c.visitingCardBackUrl || c.hasVisitingCard || c.hasVisitingCardBack) && (
                      <button
                        type="button"
                        onClick={() => openCardPreviewModal(c)}
                        className="customer-mobile-action-btn is-card"
                        title={(c.visitingCardBackUrl || c.hasVisitingCardBack) ? 'View Visiting Card (Front & Back)' : 'View Visiting Card'}
                      >
                        <CreditCard size={14} />
                        <span>Card</span>
                      </button>
                    )}
                    {canDeleteContact(c) && (
                      <button
                        type="button"
                        onClick={() => openDeleteConfirm([c])}
                        className="customer-mobile-action-btn is-danger"
                        title="Delete Contact"
                        data-testid={`contact-mobile-delete-${c.customerId}`}
                      >
                        <Trash2 size={14} />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Standardized Pagination Footer ([5, 10] rows per page) */}
        <div className="customer-pagination-footer">
          <div className="customer-pagination-left">
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '0.82rem', color: '#64748B' }}>Rows per page:</span>
              <select
                value={pageSize}
                onChange={e => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                aria-label="Rows per page"
                style={{
                  padding: '5px 10px',
                  borderRadius: '8px',
                  border: '1px solid #CBD5E1',
                  fontSize: '0.82rem',
                  backgroundColor: '#FFFFFF',
                  color: '#1E293B',
                  cursor: 'pointer'
                }}
              >
                <option value={5}>5</option>
                <option value={10}>10</option>
              </select>
            </div>
            <span style={{ fontSize: '0.82rem', color: '#64748B' }}>
              Showing {totalRecords === 0 ? 0 : (page - 1) * pageSize + 1} to{' '}
              {Math.min(page * pageSize, totalRecords)} of {totalRecords} entries
            </span>
          </div>

          <div className="customer-pagination-right">
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <button
                type="button"
                onClick={() => setPage(1)}
                disabled={page <= 1}
                aria-label="First page"
                className="customer-page-btn"
              >
                <ChevronsLeft size={15} />
              </button>

              <button
                type="button"
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page <= 1}
                aria-label="Previous page"
                className="customer-page-btn"
              >
                <ChevronLeft size={15} />
              </button>

              <span className="customer-page-active">{page}</span>

              <button
                type="button"
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                aria-label="Next page"
                className="customer-page-btn"
              >
                <ChevronRight size={15} />
              </button>

              <button
                type="button"
                onClick={() => setPage(totalPages)}
                disabled={page >= totalPages}
                aria-label="Last page"
                className="customer-page-btn"
              >
                <ChevronsRight size={15} />
              </button>
            </div>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ fontSize: '0.78rem', color: '#64748B' }}>Go to page</span>
              <input
                type="number"
                min={1}
                max={totalPages}
                value={goToPageInput}
                onChange={e => setGoToPageInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    const p = parseInt(goToPageInput, 10);
                    if (p >= 1 && p <= totalPages) setPage(p);
                  }
                }}
                aria-label="Go to page number"
                className="customer-goto-input"
              />
              <button
                type="button"
                onClick={() => {
                  const p = parseInt(goToPageInput, 10);
                  if (p >= 1 && p <= totalPages) setPage(p);
                }}
                className="customer-goto-btn"
              >
                Go ›
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Floating Action Bar (Fixed bottom center when rows are checked) */}
      {selectedIds.size > 0 && (
        <div className="customer-floating-action-bar" data-testid="contact-floating-bar">
          <span style={{ fontSize: '0.84rem', fontWeight: 600, whiteSpace: 'nowrap' }}>
            {selectedIds.size} Selected
          </span>

          <div style={{ width: '1px', height: '18px', backgroundColor: '#334155' }} />

          <button
            type="button"
            onClick={() => {
              const first = getSelectedContacts()[0];
              if (first) {
                if (onOpenSendWhatsApp) {
                  onOpenSendWhatsApp(first);
                } else {
                  setSendWhatsAppCustomer(first);
                }
              }
            }}
            className="customer-fab-action sky"
          >
            <Send size={14} /> Send WhatsApp
          </button>

          <div style={{ width: '1px', height: '18px', backgroundColor: '#334155' }} />

          <button
            type="button"
            onClick={() => void handleDownload('excel', 'selected')}
            disabled={Boolean(exportingFormat)}
            className="customer-fab-action emerald"
            data-testid="contact-fab-excel"
          >
            <FileSpreadsheet size={14} /> Excel
          </button>

          <button
            type="button"
            onClick={() => void handleDownload('csv', 'selected')}
            disabled={Boolean(exportingFormat)}
            className="customer-fab-action cyan"
            data-testid="contact-fab-csv"
          >
            <FileText size={14} /> CSV
          </button>

          {deletableSelectedContacts.length > 0 && (
            <>
              <div style={{ width: '1px', height: '18px', backgroundColor: '#334155' }} />

              <button
                type="button"
                onClick={() => openDeleteConfirm(deletableSelectedContacts)}
                disabled={deleting}
                className="customer-fab-action danger"
                data-testid="contact-fab-delete"
              >
                <Trash2 size={14} /> Delete
              </button>
            </>
          )}

          <div style={{ width: '1px', height: '18px', backgroundColor: '#334155' }} />

          <button
            type="button"
            onClick={clearSelection}
            title="Deselect All"
            aria-label="Deselect All"
            style={{
              backgroundColor: 'transparent',
              border: 'none',
              color: '#94A3B8',
              cursor: 'pointer',
              padding: '2px',
              display: 'inline-flex',
              alignItems: 'center'
            }}
          >
            <X size={17} />
          </button>
        </div>
      )}

      {/* View Customer Details Modal */}
      {viewCustomer && (
        <div
          className="modal-overlay"
          onClick={() => setViewCustomer(null)}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.6)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 20000,
            padding: '16px'
          }}
        >
          <div
            className="modal-content"
            onClick={e => e.stopPropagation()}
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '20px',
              width: '100%',
              maxWidth: '620px',
              padding: '24px',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1)',
              border: '1px solid #E7ECF3'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '20px', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
                <div
                  style={{
                    width: '44px',
                    height: '44px',
                    borderRadius: '12px',
                    backgroundColor: '#ECFEFF',
                    color: '#0E7490',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    fontWeight: 700,
                    fontSize: '0.95rem',
                    border: '1px solid #CFFAFE'
                  }}
                >
                  {getInitials(viewCustomer.customerName)}
                </div>
                <div style={{ minWidth: 0 }}>
                  <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 700, color: '#1E293B', overflowWrap: 'break-word' }}>
                    {viewCustomer.customerName}
                  </h3>
                  <div style={{ fontSize: '0.8rem', color: '#0E7490', fontWeight: 600 }}>
                    {viewCustomer.customerId}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setViewCustomer(null)}
                aria-label="Close"
                style={{
                  width: '36px',
                  height: '36px',
                  borderRadius: '10px',
                  border: '1px solid #E2E8F0',
                  background: '#F8FAFC',
                  color: '#64748B',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div className="customer-modal-detail-grid">
              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748B', display: 'block', marginBottom: '2px' }}>Company Name</span>
                <strong style={{ color: '#0F172A', overflowWrap: 'break-word' }}>{viewCustomer.companyName || '-'}</strong>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748B', display: 'block', marginBottom: '2px' }}>Designation</span>
                <strong style={{ color: '#0F172A', overflowWrap: 'break-word' }}>{viewCustomer.designation || '-'}</strong>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748B', display: 'block', marginBottom: '2px' }}>Contact Number</span>
                <strong style={{ color: '#0E7490' }}>{viewCustomer.contactNumber}</strong>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748B', display: 'block', marginBottom: '2px' }}>Alternate Number</span>
                <strong style={{ color: '#0F172A' }}>{viewCustomer.alternateContactNumber || '-'}</strong>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748B', display: 'block', marginBottom: '2px' }}>Email Address</span>
                <strong style={{ color: '#0F172A', overflowWrap: 'anywhere' }}>{viewCustomer.email || '-'}</strong>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748B', display: 'block', marginBottom: '2px' }}>Website</span>
                <strong style={{ color: '#0F172A', overflowWrap: 'anywhere' }}>{viewCustomer.website || '-'}</strong>
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <span style={{ fontSize: '0.75rem', color: '#64748B', display: 'block', marginBottom: '2px' }}>Full Address</span>
                <strong style={{ color: '#0F172A', overflowWrap: 'break-word' }}>{viewCustomer.address || '-'}</strong>
              </div>
              {viewCustomer.additionalContactDetails && (
                (viewCustomer.additionalContactDetails.extraPhones?.length || 0) > 0 ||
                (viewCustomer.additionalContactDetails.extraEmails?.length || 0) > 0 ||
                (viewCustomer.additionalContactDetails.additionalAddresses?.length || 0) > 0
              ) && (
                  <div style={{ gridColumn: '1 / -1', backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: '10px', padding: '10px 12px' }}>
                    <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#475569', display: 'block', marginBottom: '4px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                      Additional Card Details
                    </span>
                    {(viewCustomer.additionalContactDetails.extraPhones?.length || 0) > 0 && (
                      <div style={{ fontSize: '0.8rem', color: '#0F172A', marginBottom: '2px' }}>
                        <strong>More Phones:</strong> {viewCustomer.additionalContactDetails.extraPhones!.join(', ')}
                      </div>
                    )}
                    {(viewCustomer.additionalContactDetails.extraEmails?.length || 0) > 0 && (
                      <div style={{ fontSize: '0.8rem', color: '#0F172A', marginBottom: '2px' }}>
                        <strong>More Emails:</strong> {viewCustomer.additionalContactDetails.extraEmails!.join(', ')}
                      </div>
                    )}
                    {(viewCustomer.additionalContactDetails.additionalAddresses?.length || 0) > 0 && (
                      <div style={{ fontSize: '0.8rem', color: '#0F172A' }}>
                        <strong>Other Address:</strong> {viewCustomer.additionalContactDetails.additionalAddresses!.join(' | ')}
                      </div>
                    )}
                  </div>
                )}
              {(viewCustomer.visitingCardUrl || viewCustomer.visitingCardBackUrl) && (
                <div style={{ gridColumn: '1 / -1', marginTop: '4px' }}>
                  <span style={{ fontSize: '0.75rem', color: '#64748B', display: 'block', marginBottom: '6px' }}>
                    Scanned Business Card{viewCustomer.visitingCardBackUrl ? ' (Front & Back)' : ''}
                  </span>
                  <div className="customer-card-sides-grid">
                    {viewCustomer.visitingCardUrl && (
                      <div className="customer-card-side-box">
                        <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#0E7490', marginBottom: '4px' }}>Card Front</span>
                        <img
                          src={viewCustomer.visitingCardUrl}
                          alt="Saved Card Front"
                          onClick={() =>
                            setCardModalImages({
                              front: viewCustomer.visitingCardUrl || undefined,
                              back: viewCustomer.visitingCardBackUrl || undefined,
                              activeSide: 'front',
                              customerName: viewCustomer.customerName
                            })
                          }
                          style={{ width: '100%', maxHeight: '120px', objectFit: 'contain', borderRadius: '8px', cursor: 'zoom-in', backgroundColor: '#FFFFFF' }}
                        />
                      </div>
                    )}
                    {viewCustomer.visitingCardBackUrl && (
                      <div className="customer-card-side-box">
                        <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#0E7490', marginBottom: '4px' }}>Card Back</span>
                        <img
                          src={viewCustomer.visitingCardBackUrl}
                          alt="Saved Card Back"
                          onClick={() =>
                            setCardModalImages({
                              front: viewCustomer.visitingCardUrl || undefined,
                              back: viewCustomer.visitingCardBackUrl || undefined,
                              activeSide: 'back',
                              customerName: viewCustomer.customerName
                            })
                          }
                          style={{ width: '100%', maxHeight: '120px', objectFit: 'contain', borderRadius: '8px', cursor: 'zoom-in', backgroundColor: '#FFFFFF' }}
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}
              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748B', display: 'block', marginBottom: '2px' }}>Collected By</span>
                <strong style={{ color: '#0F172A' }}>{viewCustomer.collectedByName}</strong>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748B', display: 'block', marginBottom: '2px' }}>Collected Date</span>
                <strong style={{ color: '#0F172A' }}>{formatDateDDMMYYYY(viewCustomer.collectedDate) || viewCustomer.collectedDate || '-'}</strong>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748B', display: 'block', marginBottom: '4px' }}>WhatsApp Consent</span>
                {renderConsentBadge(viewCustomer.consentStatus)}
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748B', display: 'block', marginBottom: '4px' }}>Last Message Status</span>
                {renderMessageStatusBadge(viewCustomer.lastMessageStatus)}
              </div>
            </div>

            <div className="customer-modal-footer">
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => void handleDownloadSingle(viewCustomer, 'csv')}
                  className="customer-btn-secondary"
                  style={{ minHeight: '38px', padding: '0 12px', fontSize: '0.8rem' }}
                >
                  <FileText size={14} color="#0E7490" />
                  <span>Download CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadSingle(viewCustomer, 'excel')}
                  className="customer-btn-secondary"
                  style={{ minHeight: '38px', padding: '0 12px', fontSize: '0.8rem' }}
                >
                  <FileSpreadsheet size={14} color="#16A34A" />
                  <span>Download Excel</span>
                </button>
                {canDeleteContact(viewCustomer) && (
                  <button
                    type="button"
                    onClick={() => openDeleteConfirm([viewCustomer])}
                    data-testid="contact-view-modal-delete"
                    style={{
                      minHeight: '38px',
                      padding: '0 12px',
                      borderRadius: '10px',
                      border: '1px solid #FECACA',
                      backgroundColor: '#FEF2F2',
                      color: '#DC2626',
                      fontWeight: 600,
                      fontSize: '0.8rem',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px'
                    }}
                  >
                    <Trash2 size={14} />
                    <span>Delete</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setViewCustomer(null)}
                style={{
                  minHeight: '38px',
                  padding: '0 18px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  backgroundColor: '#FFFFFF',
                  color: '#475569',
                  fontWeight: 600,
                  fontSize: '0.82rem',
                  cursor: 'pointer'
                }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Customer Modal */}
      {editCustomer && (
        <div
          className="modal-overlay"
          onClick={() => setEditCustomer(null)}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.6)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 20000,
            padding: '16px'
          }}
        >
          <div
            className="modal-content"
            onClick={e => e.stopPropagation()}
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '20px',
              width: '100%',
              maxWidth: '600px',
              padding: '24px',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1)',
              border: '1px solid #E7ECF3'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '20px', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{ width: '36px', height: '36px', borderRadius: '10px', backgroundColor: '#ECFEFF', color: '#0E7490', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <User size={18} />
                </div>
                <h3 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 700, color: '#1E293B' }}>
                  Edit Contact ({editCustomer.customerId})
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setEditCustomer(null)}
                aria-label="Close"
                style={{
                  width: '36px',
                  height: '36px',
                  borderRadius: '10px',
                  border: '1px solid #E2E8F0',
                  background: '#F8FAFC',
                  color: '#64748B',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div className="customer-modal-detail-grid">
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#475569', marginBottom: '6px' }}>
                  Customer Name *
                </label>
                <input
                  type="text"
                  value={editName}
                  onChange={e => setEditName(e.target.value)}
                  className="customer-form-input"
                  style={{ minHeight: '42px', fontSize: '0.88rem' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#475569', marginBottom: '6px' }}>
                  Company Name
                </label>
                <input
                  type="text"
                  value={editCompany}
                  onChange={e => setEditCompany(e.target.value)}
                  className="customer-form-input"
                  style={{ minHeight: '42px', fontSize: '0.88rem' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#475569', marginBottom: '6px' }}>
                  Designation
                </label>
                <input
                  type="text"
                  value={editDesignation}
                  onChange={e => setEditDesignation(e.target.value)}
                  className="customer-form-input"
                  style={{ minHeight: '42px', fontSize: '0.88rem' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#475569', marginBottom: '6px' }}>
                  Contact Number *
                </label>
                <input
                  type="tel"
                  inputMode="tel"
                  value={editPhone}
                  onChange={e => setEditPhone(e.target.value)}
                  className="customer-form-input"
                  style={{ minHeight: '42px', fontSize: '0.88rem' }}
                />
              </div>

              <div style={{ gridColumn: '1 / -1' }}>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#475569', marginBottom: '6px' }}>
                  Email Address
                </label>
                <input
                  type="email"
                  value={editEmail}
                  onChange={e => setEditEmail(e.target.value)}
                  className="customer-form-input"
                  style={{ minHeight: '42px', fontSize: '0.88rem' }}
                />
              </div>

              <div style={{ gridColumn: '1 / -1' }}>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#475569', marginBottom: '6px' }}>
                  Full Address
                </label>
                <input
                  type="text"
                  value={editAddress}
                  onChange={e => setEditAddress(e.target.value)}
                  className="customer-form-input"
                  style={{ minHeight: '42px', fontSize: '0.88rem' }}
                />
              </div>
            </div>

            <div style={{ marginTop: '24px', display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                onClick={() => setEditCustomer(null)}
                style={{
                  minHeight: '42px',
                  padding: '0 18px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  backgroundColor: '#FFFFFF',
                  color: '#475569',
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveEdit}
                disabled={savingEdit}
                style={{
                  minHeight: '42px',
                  padding: '0 22px',
                  borderRadius: '10px',
                  border: 'none',
                  backgroundColor: '#0E7490',
                  color: '#FFFFFF',
                  fontWeight: 600,
                  cursor: savingEdit ? 'not-allowed' : 'pointer'
                }}
              >
                {savingEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Visiting Card Image Preview Modal (Front + Back) */}
      {cardModalImages && (
        <div
          className="modal-overlay"
          onClick={() => setCardModalImages(null)}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.78)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 20001,
            padding: '16px'
          }}
        >
          <div
            className="modal-content"
            onClick={e => e.stopPropagation()}
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '20px',
              padding: '20px',
              maxWidth: '680px',
              width: '100%',
              position: 'relative',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.2)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px', gap: '10px', flexWrap: 'wrap' }}>
              <h4 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#1E293B' }}>
                {cardModalImages.customerName ? `${cardModalImages.customerName} — Visiting Card` : 'Visiting Card Preview'}
              </h4>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                {cardModalImages.front && cardModalImages.back && (
                  <div style={{ display: 'inline-flex', borderRadius: '10px', backgroundColor: '#F1F5F9', padding: '3px' }}>
                    <button
                      type="button"
                      onClick={() => setCardModalImages(prev => (prev ? { ...prev, activeSide: 'front' } : null))}
                      style={{
                        border: 'none',
                        borderRadius: '8px',
                        padding: '5px 12px',
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        backgroundColor: cardModalImages.activeSide === 'front' ? '#0E7490' : 'transparent',
                        color: cardModalImages.activeSide === 'front' ? '#FFFFFF' : '#475569'
                      }}
                    >
                      Card Front
                    </button>
                    <button
                      type="button"
                      onClick={() => setCardModalImages(prev => (prev ? { ...prev, activeSide: 'back' } : null))}
                      style={{
                        border: 'none',
                        borderRadius: '8px',
                        padding: '5px 12px',
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        backgroundColor: cardModalImages.activeSide === 'back' ? '#0E7490' : 'transparent',
                        color: cardModalImages.activeSide === 'back' ? '#FFFFFF' : '#475569'
                      }}
                    >
                      Card Back
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setCardModalImages(null)}
                  aria-label="Close card preview"
                  style={{
                    width: '36px',
                    height: '36px',
                    border: '1px solid #E2E8F0',
                    background: '#F8FAFC',
                    borderRadius: '10px',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#64748B'
                  }}
                >
                  <X size={18} />
                </button>
              </div>
            </div>
            {cardModalImages.loading ? (
              <div style={{ padding: '48px 20px', textAlign: 'center', color: '#64748B', fontSize: '0.88rem' }}>
                Loading visiting card…
              </div>
            ) : (
              <img
                src={cardModalImages.activeSide === 'back' ? (cardModalImages.back || cardModalImages.front) : (cardModalImages.front || cardModalImages.back)}
                alt={cardModalImages.activeSide === 'back' ? 'Visiting Card Back' : 'Visiting Card Front'}
                style={{ width: '100%', borderRadius: '12px', display: 'block', objectFit: 'contain', maxHeight: '72vh', backgroundColor: '#F8FAFC' }}
              />
            )}
          </div>
        </div>
      )}

      {/* Send WhatsApp Modal */}
      {sendWhatsAppCustomer && (
        <SendWhatsAppModal
          customer={sendWhatsAppCustomer}
          isOpen={Boolean(sendWhatsAppCustomer)}
          onClose={() => setSendWhatsAppCustomer(null)}
          onSuccess={() => {
            fetchRecords();
          }}
        />
      )}

      {/* Delete Confirmation Modal */}
      {deleteTargets && deleteTargets.length > 0 && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="contact-delete-modal-title"
          data-testid="contact-delete-confirm-modal"
          onClick={() => {
            if (!deleting) {
              setDeleteTargets(null);
              setDeleteError(null);
            }
          }}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.55)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            zIndex: 2200
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '440px',
              backgroundColor: '#FFFFFF',
              borderRadius: '20px',
              padding: '24px',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.12), 0 8px 10px -6px rgba(0, 0, 0, 0.06)',
              border: '1px solid #E7ECF3'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '14px' }}>
              <div
                style={{
                  width: '44px',
                  height: '44px',
                  borderRadius: '12px',
                  backgroundColor: '#FEE2E2',
                  color: '#DC2626',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}
              >
                <Trash2 size={20} />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <h3
                  id="contact-delete-modal-title"
                  style={{ margin: 0, fontSize: '1.08rem', fontWeight: 700, color: '#1E293B' }}
                >
                  {deleteTargets.length === 1
                    ? 'Delete Contact?'
                    : `Delete ${deleteTargets.length} Contacts?`}
                </h3>
                <p style={{ margin: '6px 0 0', fontSize: '0.86rem', color: '#64748B', lineHeight: 1.5 }}>
                  {deleteTargets.length === 1 ? (
                    <>
                      Are you sure you want to permanently delete{' '}
                      <strong style={{ color: '#1E293B' }}>{deleteTargets[0].customerName}</strong>
                      {deleteTargets[0].customerId ? ` (${deleteTargets[0].customerId})` : ''}? This action cannot be undone.
                    </>
                  ) : (
                    <>
                      Are you sure you want to permanently delete{' '}
                      <strong style={{ color: '#1E293B' }}>{deleteTargets.length} selected contacts</strong>? This action cannot be undone.
                    </>
                  )}
                </p>
              </div>
            </div>

            {deleteTargets.length > 1 && (
              <div
                style={{
                  marginTop: '14px',
                  padding: '10px 12px',
                  borderRadius: '12px',
                  backgroundColor: '#F8FAFC',
                  border: '1px solid #E7ECF3',
                  maxHeight: '120px',
                  overflowY: 'auto',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                  fontSize: '0.8rem',
                  color: '#334155'
                }}
              >
                {deleteTargets.slice(0, 6).map(item => (
                  <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                    <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.customerName}
                    </span>
                    <span style={{ color: '#64748B', flexShrink: 0 }}>{item.customerId}</span>
                  </div>
                ))}
                {deleteTargets.length > 6 && (
                  <div style={{ color: '#64748B', fontSize: '0.76rem' }}>
                    + {deleteTargets.length - 6} more contacts
                  </div>
                )}
              </div>
            )}

            {deleteError && (
              <div
                role="alert"
                data-testid="contact-delete-error"
                style={{
                  marginTop: '14px',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  backgroundColor: '#FEF2F2',
                  border: '1px solid #FECACA',
                  color: '#B91C1C',
                  fontSize: '0.82rem',
                  fontWeight: 500
                }}
              >
                {deleteError}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '20px' }}>
              <button
                type="button"
                disabled={deleting}
                onClick={() => {
                  setDeleteTargets(null);
                  setDeleteError(null);
                }}
                data-testid="contact-delete-cancel-btn"
                style={{
                  minHeight: '40px',
                  padding: '0 16px',
                  borderRadius: '12px',
                  border: '1px solid #CBD5E1',
                  backgroundColor: '#FFFFFF',
                  color: '#334155',
                  fontWeight: 600,
                  fontSize: '0.85rem',
                  cursor: deleting ? 'not-allowed' : 'pointer',
                  opacity: deleting ? 0.65 : 1
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void confirmDeleteContacts()}
                data-testid="contact-delete-confirm-btn"
                style={{
                  minHeight: '40px',
                  padding: '0 18px',
                  borderRadius: '12px',
                  border: 'none',
                  backgroundColor: '#EF4444',
                  color: '#FFFFFF',
                  fontWeight: 600,
                  fontSize: '0.85rem',
                  cursor: deleting ? 'wait' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  opacity: deleting ? 0.8 : 1
                }}
              >
                {deleting ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
                <span>
                  {deleting
                    ? 'Deleting...'
                    : deleteTargets.length === 1
                      ? 'Delete Contact'
                      : `Delete (${deleteTargets.length})`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
