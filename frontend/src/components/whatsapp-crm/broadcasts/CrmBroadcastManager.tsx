/**
 * WhatsApp CRM Broadcast Manager for BUSINZ HRMS
 * Desktop: Clean Campaign Table | Mobile: Compact Campaign List + 3-Step Wizard
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Send,
  Plus,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  ShieldAlert,
  RefreshCw,
  CheckCheck,
  X,
  Sparkles,
  Smartphone,
  Search,
  Users,
  CheckSquare,
  Square,
  ChevronDown,
  ChevronUp,
  Image as ImageIcon,
  MessageSquare,
  Check,
  Clock,
  Phone,
  Download
} from 'lucide-react';
import { crmService, resolveTemplateHeaderImageUrl } from '../../../services/crmService';
import { renderWhatsAppFormattedText } from '../../../utils/whatsappFormatting';
import { downloadExcel } from '../../../utils/exportUtils';
import type { CrmBroadcast, CrmBroadcastRecipient, CrmContact, CrmTemplate } from '../../../types/crm';

export type BroadcastRecipientFilterTab = 'all' | 'sent' | 'delivered' | 'read' | 'failed';

export const matchesBroadcastRecipientTab = (
  rawStatus?: string | null,
  tab: BroadcastRecipientFilterTab = 'all'
): boolean => {
  const s = String(rawStatus || '').toLowerCase();
  if (tab === 'all') return true;
  if (tab === 'sent') return ['sent', 'delivered', 'read', 'replied'].includes(s);
  if (tab === 'delivered') return ['delivered', 'read', 'replied'].includes(s);
  if (tab === 'read') return ['read', 'replied'].includes(s);
  if (tab === 'failed') return ['failed', 'skipped_no_consent'].includes(s);
  return true;
};

const formatRecipientErrorSummary = (rawError?: string | null): string => {
  const err = String(rawError || '').trim();
  if (!err) return '';
  try {
    if (err.startsWith('[') || err.startsWith('{')) {
      const parsed = JSON.parse(err);
      const item = Array.isArray(parsed) ? parsed[0] : (parsed.error || parsed);
      if (item) {
        const code = item.code ? `Meta #${item.code}: ` : '';
        const detail = item.error_data?.details || item.error_user_msg || item.title || item.message;
        if (detail) return `${code}${detail}`;
      }
    }
  } catch {
    // Plain text fallback
  }
  return err;
};

const formatRecipientTimestamp = (iso?: string | null): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString([], {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
};

interface CrmBroadcastManagerProps {
  onOpenChat?: (contactId: string) => void;
}

interface VariableMapping {
  source: 'name' | 'company' | 'phone' | 'custom';
  customValue: string;
}

const getInitials = (name?: string): string => {
  const parts = (name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'C';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

export const CrmBroadcastManager: React.FC<CrmBroadcastManagerProps> = ({ onOpenChat }) => {
  const [broadcasts, setBroadcasts] = useState<CrmBroadcast[]>([]);
  const [loading, setLoading] = useState<boolean>(false);

  // Broadcast Recipients Breakdown Modal state
  const [detailBroadcast, setDetailBroadcast] = useState<CrmBroadcast | null>(null);
  const [detailRecipients, setDetailRecipients] = useState<CrmBroadcastRecipient[]>([]);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<BroadcastRecipientFilterTab>('all');
  const [detailSearch, setDetailSearch] = useState<string>('');
  const [exportingReport, setExportingReport] = useState<boolean>(false);
  const detailReqSeqRef = useRef<number>(0);

  // Wizard state
  const [showWizard, setShowWizard] = useState<boolean>(false);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [campaignName, setCampaignName] = useState<string>('');
  const [templates, setTemplates] = useState<CrmTemplate[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<CrmTemplate | null>(null);

  // Dynamic variable mappings: { [varNumber: number]: VariableMapping }
  const [variableMappings, setVariableMappings] = useState<{ [key: number]: VariableMapping }>({});
  const [broadcastHeaderUrl, setBroadcastHeaderUrl] = useState<string>('');
  const [uploadingBroadcastHeader, setUploadingBroadcastHeader] = useState<boolean>(false);
  const [showBroadcastHeaderUrlInput, setShowBroadcastHeaderUrlInput] = useState<boolean>(false);
  const [broadcastHeaderError, setBroadcastHeaderError] = useState<string | null>(null);
  const broadcastHeaderFileInputRef = useRef<HTMLInputElement>(null);

  // Audience targeting & individual recipient selection
  const [targetCategory, setTargetCategory] = useState<string>('All');
  const [contacts, setContacts] = useState<CrmContact[]>([]);
  const [loadingAudience, setLoadingAudience] = useState<boolean>(false);
  const [recipientSearch, setRecipientSearch] = useState<string>('');
  const [selectedContactIds, setSelectedContactIds] = useState<Set<string>>(new Set());
  const [showExcludedList, setShowExcludedList] = useState<boolean>(false);

  // Sending status
  const [isDispatching, setIsDispatching] = useState<boolean>(false);
  const [dispatchProgress, setDispatchProgress] = useState<string>('');

  useEffect(() => {
    loadBroadcasts();
  }, []);

  const loadBroadcasts = async () => {
    setLoading(true);
    try {
      const data = await crmService.getBroadcasts();
      setBroadcasts(data);
    } catch (err) {
      console.error('Failed to load broadcasts:', err);
    } finally {
      setLoading(false);
    }
  };

  const openBroadcastDetails = async (
    broadcast: CrmBroadcast,
    initialTab: BroadcastRecipientFilterTab = 'all'
  ) => {
    const reqSeq = ++detailReqSeqRef.current;
    setDetailBroadcast(broadcast);
    setDetailTab(initialTab);
    setDetailSearch('');
    setDetailError(null);
    setDetailRecipients([]);
    setDetailLoading(true);

    try {
      const res = await crmService.getBroadcastById(broadcast.id);
      if (reqSeq !== detailReqSeqRef.current) return;
      if (res.broadcast) {
        setDetailBroadcast(res.broadcast);
      }
      setDetailRecipients(res.recipients || []);
    } catch (err: any) {
      if (reqSeq !== detailReqSeqRef.current) return;
      setDetailError(err?.message || 'Failed to load broadcast recipients.');
    } finally {
      if (reqSeq === detailReqSeqRef.current) {
        setDetailLoading(false);
      }
    }
  };

  const closeBroadcastDetails = () => {
    detailReqSeqRef.current++;
    setDetailBroadcast(null);
    setDetailRecipients([]);
    setDetailError(null);
    setDetailSearch('');
  };

  const handleDownloadBroadcastExcel = async () => {
    if (!detailBroadcast || filteredDetailRecipients.length === 0 || exportingReport) return;
    setExportingReport(true);
    try {
      const tabLabelMap: Record<BroadcastRecipientFilterTab, string> = {
        all: 'All_Recipients',
        sent: 'Sent',
        delivered: 'Delivered',
        read: 'Read',
        failed: 'Failed',
      };
      const statusLabelMap: Record<string, string> = {
        read: 'Read',
        replied: 'Replied',
        delivered: 'Delivered',
        sent: 'Sent',
        failed: 'Failed',
        skipped_no_consent: 'Skipped (No Consent)',
        pending: 'Pending',
        sending: 'Sending',
      };

      const rows = filteredDetailRecipients.map((r, index) => ({
        sno: index + 1,
        contactName: r.contactName || r.phone || 'Unknown Contact',
        phone: r.phone || '',
        companyName: r.companyName || '—',
        category: r.category || '—',
        status: statusLabelMap[String(r.status || '').toLowerCase()] || r.status || 'Pending',
        sentAt: formatRecipientTimestamp(r.sentAt),
        deliveredAt: formatRecipientTimestamp(r.deliveredAt),
        readAt: formatRecipientTimestamp(r.readAt),
        failureReason: formatRecipientErrorSummary(r.errorMessage) || '—',
      }));

      const rawCampaign = (detailBroadcast.name || detailBroadcast.campaignName || 'Broadcast').trim();
      const safeCampaign = rawCampaign.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'Broadcast';
      const filename = `${safeCampaign}_${tabLabelMap[detailTab]}`;

      await downloadExcel(
        rows,
        filename,
        [
          { key: 'sno', label: 'S.No' },
          { key: 'contactName', label: 'Contact Name' },
          { key: 'phone', label: 'Phone Number' },
          { key: 'companyName', label: 'Company' },
          { key: 'category', label: 'Category' },
          { key: 'status', label: 'Status' },
          { key: 'sentAt', label: 'Sent At' },
          { key: 'deliveredAt', label: 'Delivered At' },
          { key: 'readAt', label: 'Read At' },
          { key: 'failureReason', label: 'Failure Reason' },
        ],
        {
          sheetName: tabLabelMap[detailTab].slice(0, 31),
          styledTable: true,
          freezeHeader: true,
          columnAlignments: ['center', 'left', 'left', 'left', 'left', 'center', 'left', 'left', 'left', 'left'],
          columnFormats: ['integer', 'text', 'text', 'text', 'text', 'text', 'text', 'text', 'text', 'text'],
          minColumnWidths: [7, 26, 18, 22, 16, 14, 18, 18, 18, 42],
        }
      );
    } catch (err) {
      console.error('Failed to export broadcast recipients to Excel:', err);
      alert('Failed to download Excel file. Please try again.');
    } finally {
      setExportingReport(false);
    }
  };

  const detailTabCounts = useMemo(() => {
    if (detailRecipients.length === 0 && detailBroadcast && detailLoading) {
      return {
        all: detailBroadcast.totalRecipients || 0,
        sent: detailBroadcast.sentCount || 0,
        delivered: detailBroadcast.deliveredCount || 0,
        read: detailBroadcast.readCount || 0,
        failed: detailBroadcast.failedCount || 0,
      };
    }
    return {
      all: detailRecipients.length,
      sent: detailRecipients.filter(r => matchesBroadcastRecipientTab(r.status, 'sent')).length,
      delivered: detailRecipients.filter(r => matchesBroadcastRecipientTab(r.status, 'delivered')).length,
      read: detailRecipients.filter(r => matchesBroadcastRecipientTab(r.status, 'read')).length,
      failed: detailRecipients.filter(r => matchesBroadcastRecipientTab(r.status, 'failed')).length,
    };
  }, [detailRecipients, detailBroadcast, detailLoading]);

  const filteredDetailRecipients = useMemo(() => {
    const byTab = detailRecipients.filter(r => matchesBroadcastRecipientTab(r.status, detailTab));
    const q = detailSearch.trim().toLowerCase();
    if (!q) return byTab;
    return byTab.filter(r => {
      const errTxt = formatRecipientErrorSummary(r.errorMessage).toLowerCase();
      return (
        String(r.contactName || '').toLowerCase().includes(q) ||
        String(r.phone || '').toLowerCase().includes(q) ||
        String(r.companyName || '').toLowerCase().includes(q) ||
        String(r.category || '').toLowerCase().includes(q) ||
        errTxt.includes(q)
      );
    });
  }, [detailRecipients, detailTab, detailSearch]);

  const renderRecipientStatusBadge = (status?: string) => {
    const s = String(status || 'pending').toLowerCase();
    if (s === 'read' || s === 'replied') {
      return (
        <span className="crm-recipient-status-badge status-read">
          <CheckCheck size={12} />
          <span>{s === 'replied' ? 'Replied' : 'Read'}</span>
        </span>
      );
    }
    if (s === 'delivered') {
      return (
        <span className="crm-recipient-status-badge status-delivered">
          <CheckCheck size={12} />
          <span>Delivered</span>
        </span>
      );
    }
    if (s === 'sent') {
      return (
        <span className="crm-recipient-status-badge status-sent">
          <Check size={12} />
          <span>Sent</span>
        </span>
      );
    }
    if (s === 'failed' || s === 'skipped_no_consent') {
      return (
        <span className="crm-recipient-status-badge status-failed">
          <AlertCircle size={12} />
          <span>{s === 'skipped_no_consent' ? 'Skipped' : 'Failed'}</span>
        </span>
      );
    }
    return (
      <span className="crm-recipient-status-badge status-pending">
        <Clock size={12} />
        <span>Pending</span>
      </span>
    );
  };

  const startNewBroadcastWizard = async () => {
    setShowWizard(true);
    setStep(1);
    setTargetCategory('All');
    setRecipientSearch('');
    setSelectedContactIds(new Set());
    setShowExcludedList(false);
    setCampaignName(`Broadcast ${new Date().toLocaleDateString()}`);
    try {
      const tmpls = await crmService.getTemplates();
      const approvedOnly = tmpls.filter((t: any) => (t.status || '').toUpperCase() === 'APPROVED');
      setTemplates(approvedOnly);
      if (approvedOnly.length > 0) {
        setSelectedTemplate(approvedOnly[0]);
      } else {
        setSelectedTemplate(null);
      }
    } catch (err) {
      console.error('Failed to load templates for broadcast:', err);
    }
  };

  const extractVariables = (tmpl: CrmTemplate | null): number[] => {
    if (!tmpl?.bodyText) return [];
    const matches = tmpl.bodyText.match(/\{\{(\d+)\}\}/g) || [];
    const nums = matches.map(m => parseInt(m.replace(/\D/g, ''), 10));
    return Array.from(new Set(nums)).sort((a, b) => a - b);
  };

  useEffect(() => {
    if (!selectedTemplate) {
      setVariableMappings({});
      setBroadcastHeaderUrl('');
      setBroadcastHeaderError(null);
      setShowBroadcastHeaderUrlInput(false);
      return;
    }
    setBroadcastHeaderUrl(resolveTemplateHeaderImageUrl(selectedTemplate) || '');
    setBroadcastHeaderError(null);
    setShowBroadcastHeaderUrlInput(false);
    const vars = extractVariables(selectedTemplate);
    const initial: { [key: number]: VariableMapping } = {};
    vars.forEach((v, idx) => {
      const defaultSource = idx === 0 ? 'name' : idx === 1 ? 'company' : 'custom';
      const exampleVal = selectedTemplate.bodyExampleValues?.[idx] || '';
      initial[v] = {
        source: defaultSource,
        customValue: exampleVal || `Sample ${v}`
      };
    });
    setVariableMappings(initial);
  }, [selectedTemplate]);

  const handleBroadcastHeaderUpload = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      setBroadcastHeaderError('Please select a valid PNG, JPG, or WEBP image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setBroadcastHeaderError('Header image must be 5 MB or smaller.');
      return;
    }
    setBroadcastHeaderError(null);
    setUploadingBroadcastHeader(true);
    try {
      const uploaded = await crmService.uploadHeaderMedia(file);
      const nextUrl = uploaded.publicUrl || uploaded.url;
      setBroadcastHeaderUrl(nextUrl);
      if (selectedTemplate?.id) {
        try {
          const updated = await crmService.updateTemplateHeaderMedia(selectedTemplate.id, { headerUrl: nextUrl });
          setSelectedTemplate(updated);
          setTemplates(prev => prev.map(t => (t.id === updated.id ? updated : t)));
        } catch {
          // Still use nextUrl for this broadcast
        }
      }
    } catch (err: any) {
      setBroadcastHeaderError(err?.message || 'Failed to upload header image.');
    } finally {
      setUploadingBroadcastHeader(false);
    }
  };

  useEffect(() => {
    if (showWizard && step >= 3) {
      calculateAudience();
    }
  }, [showWizard, step, targetCategory]);

  const calculateAudience = async () => {
    setLoadingAudience(true);
    setRecipientSearch('');
    setShowExcludedList(false);
    try {
      const chunkSize = 500;
      const allLoaded: CrmContact[] = [];
      const seenIds = new Set<string>();
      let offset = 0;

      for (let pageIdx = 0; pageIdx < 10; pageIdx++) {
        const res = await crmService.getContacts({
          category: targetCategory === 'All' ? undefined : targetCategory,
          limit: chunkSize,
          offset
        });
        const batch = res.contacts || [];
        for (const c of batch) {
          if (!seenIds.has(c.id)) {
            seenIds.add(c.id);
            allLoaded.push(c);
          }
        }
        if (batch.length < chunkSize || allLoaded.length >= (res.total || allLoaded.length)) {
          break;
        }
        offset += chunkSize;
      }

      setContacts(allLoaded);
      const eligibleIds = allLoaded
        .filter(c => c.consentStatus === 'Opted In')
        .map(c => c.id);
      setSelectedContactIds(new Set(eligibleIds));
    } catch (err) {
      console.error('Error calculating audience:', err);
      setContacts([]);
      setSelectedContactIds(new Set());
    } finally {
      setLoadingAudience(false);
    }
  };

  const eligibleContacts = useMemo(
    () => contacts.filter(c => c.consentStatus === 'Opted In'),
    [contacts]
  );

  const excludedContacts = useMemo(
    () => contacts.filter(c => c.consentStatus !== 'Opted In'),
    [contacts]
  );

  const filteredEligibleContacts = useMemo(() => {
    const q = recipientSearch.trim().toLowerCase();
    if (!q) return eligibleContacts;
    return eligibleContacts.filter(c =>
      (c.name || '').toLowerCase().includes(q) ||
      (c.phone || '').toLowerCase().includes(q) ||
      (c.companyName || '').toLowerCase().includes(q) ||
      (c.designation || '').toLowerCase().includes(q) ||
      (c.category || '').toLowerCase().includes(q)
    );
  }, [eligibleContacts, recipientSearch]);

  const selectedEligibleContacts = useMemo(
    () => eligibleContacts.filter(c => selectedContactIds.has(c.id)),
    [eligibleContacts, selectedContactIds]
  );

  const allVisibleSelected =
    filteredEligibleContacts.length > 0 &&
    filteredEligibleContacts.every(c => selectedContactIds.has(c.id));

  const isAllEligibleSelected =
    eligibleContacts.length > 0 &&
    selectedEligibleContacts.length === eligibleContacts.length;

  const handleToggleContact = (contactId: string) => {
    setSelectedContactIds(prev => {
      const next = new Set(prev);
      if (next.has(contactId)) next.delete(contactId);
      else next.add(contactId);
      return next;
    });
  };

  const handleSelectAllVisible = () => {
    setSelectedContactIds(prev => {
      const next = new Set(prev);
      for (const c of filteredEligibleContacts) {
        next.add(c.id);
      }
      return next;
    });
  };

  const handleDeselectAllVisible = () => {
    if (!recipientSearch.trim()) {
      setSelectedContactIds(new Set());
      return;
    }
    setSelectedContactIds(prev => {
      const next = new Set(prev);
      for (const c of filteredEligibleContacts) {
        next.delete(c.id);
      }
      return next;
    });
  };

  const resolveVariableForContact = (varNum: number, contact: CrmContact): string => {
    const mapping = variableMappings[varNum];
    if (!mapping) return '';
    if (mapping.source === 'name') return contact.name || 'Valued Customer';
    if (mapping.source === 'company') return contact.companyName || 'Valued Organization';
    if (mapping.source === 'phone') return contact.phone || '';
    return mapping.customValue || `[Val ${varNum}]`;
  };

  const getPreviewBodyText = (): string => {
    if (!selectedTemplate?.bodyText) return '';
    let text = selectedTemplate.bodyText;
    const vars = extractVariables(selectedTemplate);
    vars.forEach(v => {
      const mapping = variableMappings[v];
      let sampleVal = 'Alex Morgan';
      if (mapping) {
        if (mapping.source === 'name') sampleVal = 'Alex Morgan';
        else if (mapping.source === 'company') sampleVal = 'Acme Corp';
        else if (mapping.source === 'phone') sampleVal = '+91 98765 43210';
        else sampleVal = mapping.customValue || `[Var ${v}]`;
      }
      text = text.replace(new RegExp(`\\{\\{${v}\\}\\}`, 'g'), sampleVal);
    });
    return text;
  };

  const handleDispatchBroadcast = async () => {
    if (!selectedTemplate || selectedEligibleContacts.length === 0) return;
    setIsDispatching(true);
    setDispatchProgress('Initializing broadcast campaign...');

    try {
      const recipientsToSend = selectedEligibleContacts;
      const vars = extractVariables(selectedTemplate);

      const created = await crmService.createBroadcast({
        name: campaignName.trim() || `Broadcast ${new Date().toLocaleDateString()}`,
        templateName: selectedTemplate.name,
        templateLanguage: selectedTemplate.language || 'en',
        templateVariables: variableMappings,
        audienceFilter: {
          category: targetCategory,
          selectionMode: isAllEligibleSelected ? 'all' : 'selected',
          contactIds: recipientsToSend.map(c => c.id),
          consentStatus: 'Opted In'
        },
        status: 'sending',
        totalRecipients: recipientsToSend.length
      });

      let successCount = 0;
      let failCount = 0;
      let restrictedCount = 0;

      for (let i = 0; i < recipientsToSend.length; i++) {
        const contact = recipientsToSend[i];
        setDispatchProgress(`Dispatching message ${i + 1} of ${recipientsToSend.length} to ${contact.name}...`);

        const bodyParameters = vars.map(v => resolveVariableForContact(v, contact));
        const effectiveHeaderUrl =
          selectedTemplate.headerType === 'IMAGE'
            ? (broadcastHeaderUrl.trim() || resolveTemplateHeaderImageUrl(selectedTemplate) || 'https://hrms.businz.com/vrm-banner.png')
            : (resolveTemplateHeaderImageUrl(selectedTemplate, null) || undefined);

        try {
          await crmService.sendTemplateMessage({
            contactId: contact.id,
            recipientPhone: contact.phone,
            recipientName: contact.name,
            templateName: selectedTemplate.name,
            language: selectedTemplate.language || 'en',
            category: selectedTemplate.category,
            bodyParameters,
            headerType: selectedTemplate.headerType || undefined,
            headerUrl: effectiveHeaderUrl || undefined,
            broadcastId: created?.id
          });
          successCount++;
        } catch (dispatchErr: any) {
          const errText = dispatchErr?.message || '';
          if (errText.includes('131049') || errText.includes('cooling-off period') || dispatchErr?.errorCode === 131049) {
            restrictedCount++;
          }
          console.warn(`Failed sending to ${contact.phone}:`, dispatchErr);
          failCount++;
        }
      }

      if (created?.id) {
        await crmService.updateBroadcastStatus(
          created.id,
          successCount > 0 ? 'completed' : 'failed'
        );
      }

      const summaryMsg =
        `Broadcast Dispatch Finished!\n\n` +
        `• Recipients Selected: ${recipientsToSend.length}\n` +
        `• Accepted by Meta: ${successCount}\n` +
        `• Immediate Failures: ${failCount}` +
        (restrictedCount > 0 ? ` (${restrictedCount} restricted by Meta marketing limits)` : '') +
        `\n\nDelivery and read statuses will synchronize in real-time as Meta webhooks arrive.`;

      alert(summaryMsg);
      setShowWizard(false);
      loadBroadcasts();
    } catch (err: any) {
      alert(`Broadcast dispatch error: ${err.message}`);
    } finally {
      setIsDispatching(false);
      setDispatchProgress('');
    }
  };

  const templateVars = extractVariables(selectedTemplate);

  const renderStatusPill = (status?: string) => {
    const norm = (status || 'draft').toLowerCase();
    if (norm === 'sent' || norm === 'completed') {
      return <span className="crm-status-pill approved">Sent</span>;
    }
    if (norm === 'sending') {
      return <span className="crm-status-pill pending">Sending</span>;
    }
    if (norm === 'failed') {
      return <span className="crm-status-pill rejected">Failed</span>;
    }
    return <span className="crm-status-pill draft">{status || 'Draft'}</span>;
  };

  return (
    <div className="crm-broadcasts-view">
      {/* Unified Broadcasts Card */}
      <div className="crm-surface-card">
        {/* Compact Toolbar */}
        <div className="crm-section-toolbar">
          <div>
            <h2 className="crm-section-title">Broadcast Campaigns</h2>
            <p className="crm-section-subtitle">
              Send approved WhatsApp templates to consented contact segments
            </p>
          </div>

          <div className="crm-section-actions">
            <button
              type="button"
              onClick={loadBroadcasts}
              title="Refresh campaigns"
              aria-label="Refresh campaigns"
              className="crm-icon-btn bordered"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            </button>

            <button
              type="button"
              onClick={startNewBroadcastWizard}
              className="crm-primary-btn"
            >
              <Plus size={16} />
              <span>New Broadcast Campaign</span>
            </button>
          </div>
        </div>

        {/* Desktop Table (>= 768px) */}
        <div className="crm-broadcasts-desktop-table">
          <table className="crm-clean-table">
            <thead>
              <tr>
                <th>Campaign</th>
                <th>Template</th>
                <th>Audience</th>
                <th>Recipients</th>
                <th>Sent</th>
                <th>Delivered</th>
                <th>Read</th>
                <th>Failed</th>
                <th>Status</th>
                <th style={{ textAlign: 'right' }}>Date</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={10} className="crm-table-empty-cell">
                    Loading campaigns...
                  </td>
                </tr>
              ) : broadcasts.length === 0 ? (
                <tr>
                  <td colSpan={10} className="crm-table-empty-cell">
                    <div className="crm-compact-empty">
                      <Send size={24} style={{ opacity: 0.4, margin: '0 auto 6px' }} />
                      <div style={{ fontWeight: 600, color: '#17212C' }}>No broadcast campaigns yet</div>
                      <div style={{ fontSize: '0.78rem', color: '#667085', marginTop: '2px' }}>
                        Click &ldquo;New Broadcast Campaign&rdquo; to send an approved template.
                      </div>
                    </div>
                  </td>
                </tr>
              ) : (
                broadcasts.map(b => (
                  <tr key={b.id}>
                    <td style={{ fontWeight: 600, color: '#17212C' }}>
                      <button
                        type="button"
                        onClick={() => openBroadcastDetails(b, 'all')}
                        className="crm-broadcast-name-link"
                        title="Click to inspect all recipients for this broadcast"
                      >
                        {b.name || b.campaignName || 'Campaign'}
                      </button>
                    </td>
                    <td style={{ color: '#0E7490', fontFamily: 'monospace', fontSize: '0.8rem' }}>
                      {b.templateName}
                    </td>
                    <td>
                      <span className="crm-subtle-pill">
                        {(() => {
                          const cat = b.targetCategory || b.audienceFilter?.category || 'All Contacts';
                          if (b.audienceFilter?.selectionMode === 'selected') {
                            const count = Array.isArray(b.audienceFilter?.contactIds)
                              ? b.audienceFilter.contactIds.length
                              : b.totalRecipients || 0;
                            return `${cat} (${count} Selected)`;
                          }
                          return cat;
                        })()}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        onClick={() => openBroadcastDetails(b, 'all')}
                        className="crm-metric-click-btn neutral"
                        title="View all recipients"
                      >
                        {b.totalRecipients || 0}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        onClick={() => openBroadcastDetails(b, 'sent')}
                        className="crm-metric-click-btn sent"
                        title="View sent recipients"
                      >
                        {b.sentCount || 0}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        onClick={() => openBroadcastDetails(b, 'delivered')}
                        className="crm-metric-click-btn delivered"
                        title="View delivered recipients"
                      >
                        {b.deliveredCount || 0}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        onClick={() => openBroadcastDetails(b, 'read')}
                        className="crm-metric-click-btn read"
                        title="View read recipients"
                      >
                        {b.readCount || 0}
                      </button>
                    </td>
                    <td>
                      <button
                        type="button"
                        onClick={() => openBroadcastDetails(b, 'failed')}
                        className={`crm-metric-click-btn ${(b.failedCount || 0) > 0 ? 'failed' : 'muted'}`}
                        title="View failed recipients & reasons"
                      >
                        {b.failedCount || 0}
                      </button>
                    </td>
                    <td>{renderStatusPill(b.status)}</td>
                    <td style={{ textAlign: 'right', color: '#667085', fontSize: '0.78rem', whiteSpace: 'nowrap' }}>
                      {b.createdAt ? new Date(b.createdAt).toLocaleDateString() : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Compact Campaign List (< 768px) */}
        <div className="crm-broadcasts-mobile-list">
          {loading ? (
            <div className="crm-mobile-empty-box">Loading campaigns...</div>
          ) : broadcasts.length === 0 ? (
            <div className="crm-mobile-empty-box">
              <Send size={26} color="#94A3B8" style={{ margin: '0 auto 8px', opacity: 0.6 }} />
              <div style={{ fontWeight: 600, fontSize: '0.9rem', color: '#17212C' }}>No campaigns yet</div>
              <div style={{ fontSize: '0.78rem', color: '#667085', marginTop: '2px' }}>
                Tap &ldquo;New Broadcast Campaign&rdquo; above to send a broadcast.
              </div>
            </div>
          ) : (
            broadcasts.map(b => (
              <div key={b.id} className="crm-mobile-broadcast-item">
                <div className="crm-mobile-broadcast-top">
                  <div style={{ minWidth: 0 }}>
                    <div className="crm-mobile-broadcast-name">
                      {b.name || b.campaignName || 'Campaign'}
                    </div>
                    <div className="crm-mobile-broadcast-template">
                      {b.templateName} • {b.targetCategory || b.audienceFilter?.category || 'All'}
                    </div>
                  </div>
                  {renderStatusPill(b.status)}
                </div>

                <div className="crm-mobile-broadcast-metrics">
                  <button
                    type="button"
                    onClick={() => openBroadcastDetails(b, 'all')}
                    className="crm-mobile-metric-pill"
                  >
                    Total: <strong>{b.totalRecipients || 0}</strong>
                  </button>
                  <button
                    type="button"
                    onClick={() => openBroadcastDetails(b, 'sent')}
                    className="crm-mobile-metric-pill"
                  >
                    Sent: <strong style={{ color: '#0E7490' }}>{b.sentCount || 0}</strong>
                  </button>
                  <button
                    type="button"
                    onClick={() => openBroadcastDetails(b, 'delivered')}
                    className="crm-mobile-metric-pill"
                  >
                    Delivered: <strong style={{ color: '#16A34A' }}>{b.deliveredCount || 0}</strong>
                  </button>
                  <button
                    type="button"
                    onClick={() => openBroadcastDetails(b, 'read')}
                    className="crm-mobile-metric-pill"
                  >
                    Read: <strong style={{ color: '#0284C7' }}>{b.readCount || 0}</strong>
                  </button>
                  <button
                    type="button"
                    onClick={() => openBroadcastDetails(b, 'failed')}
                    className="crm-mobile-metric-pill"
                  >
                    Failed:{' '}
                    <strong style={{ color: (b.failedCount || 0) > 0 ? '#DC2626' : '#64748B' }}>
                      {b.failedCount || 0}
                    </strong>
                  </button>
                  <span style={{ marginLeft: 'auto', color: '#667085' }}>
                    {b.createdAt ? new Date(b.createdAt).toLocaleDateString() : '—'}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Multi-Step Broadcast Campaign Wizard Modal */}
      {showWizard && (
        <div
          className="modal-overlay"
          onClick={() => !isDispatching && setShowWizard(false)}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.55)',
            backdropFilter: 'blur(3px)',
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
              borderRadius: '18px',
              padding: '24px',
              width: '700px',
              maxWidth: '95vw',
              maxHeight: '90vh',
              overflowY: 'auto',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.15)',
              border: '1px solid #E5E7EB',
              display: 'flex',
              flexDirection: 'column',
              gap: '18px'
            }}
          >
            {/* Modal Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
              <div>
                <h3 style={{ margin: '0 0 2px', fontSize: '1.12rem', color: '#17212C', fontWeight: 700 }}>
                  New Broadcast Campaign
                </h3>
                <span style={{ fontSize: '0.8rem', color: '#667085' }}>
                  {step === 1 && 'Step 1 of 3: Select Approved Template'}
                  {step === 2 && 'Step 2 of 3: Variables & Message Preview'}
                  {step === 3 && 'Step 3 of 3: Target Audience & Consent Check'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowWizard(false)}
                disabled={isDispatching}
                className="crm-icon-btn"
                aria-label="Close modal"
              >
                <X size={18} />
              </button>
            </div>

            {/* Stepper Progress Bar */}
            <div style={{ display: 'flex', gap: '6px' }}>
              {[1, 2, 3].map(s => (
                <div
                  key={s}
                  style={{
                    flex: 1,
                    height: '4px',
                    borderRadius: '2px',
                    backgroundColor: s <= step ? '#0E7490' : '#E5E7EB',
                    transition: 'background-color 0.2s ease'
                  }}
                />
              ))}
            </div>

            {/* STEP 1: Select Template */}
            {step === 1 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div>
                  <label className="crm-form-label">Campaign Name *</label>
                  <input
                    type="text"
                    value={campaignName}
                    onChange={e => setCampaignName(e.target.value)}
                    placeholder="e.g. Monthly Update 2026"
                    className="crm-form-input"
                  />
                </div>

                <div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                    <label className="crm-form-label" style={{ marginBottom: 0 }}>
                      Approved Template *
                    </label>
                    <span style={{ fontSize: '0.75rem', color: '#0E7490', fontWeight: 600 }}>
                      {templates.length} Approved
                    </span>
                  </div>

                  {templates.length === 0 ? (
                    <div
                      style={{
                        padding: '24px 16px',
                        textAlign: 'center',
                        backgroundColor: '#FEF2F2',
                        borderRadius: '12px',
                        border: '1px solid #FECACA',
                        color: '#991B1B'
                      }}
                    >
                      <AlertCircle size={24} style={{ margin: '0 auto 6px', color: '#DC2626' }} />
                      <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>No Approved Templates Found</div>
                      <p style={{ margin: '4px 0 0', fontSize: '0.78rem', color: '#B91C1C' }}>
                        Only Meta-approved templates can be used for broadcast campaigns.
                      </p>
                    </div>
                  ) : (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                        maxHeight: '260px',
                        overflowY: 'auto'
                      }}
                    >
                      {templates.map(tmpl => {
                        const isSelected = selectedTemplate?.id === tmpl.id || selectedTemplate?.name === tmpl.name;
                        const varsCount = extractVariables(tmpl).length;

                        return (
                          <div
                            key={tmpl.id || tmpl.name}
                            onClick={() => setSelectedTemplate(tmpl)}
                            style={{
                              padding: '12px 14px',
                              borderRadius: '12px',
                              border: isSelected ? '1.5px solid #0E7490' : '1px solid #E5E7EB',
                              backgroundColor: isSelected ? '#ECFEFF' : '#FFFFFF',
                              cursor: 'pointer'
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '4px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                <span style={{ fontWeight: 700, color: '#17212C', fontSize: '0.88rem', fontFamily: 'monospace' }}>
                                  {tmpl.name}
                                </span>
                                <span className="crm-subtle-pill">{tmpl.category}</span>
                                <span style={{ fontSize: '0.72rem', color: '#667085' }}>({tmpl.language})</span>
                              </div>

                              {varsCount > 0 && (
                                <span style={{ fontSize: '0.7rem', color: '#0E7490', fontWeight: 600 }}>
                                  {varsCount} var{varsCount > 1 ? 's' : ''}
                                </span>
                              )}
                            </div>

                            <div
                              style={{
                                fontSize: '0.8rem',
                                color: '#667085',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                display: '-webkit-box',
                                WebkitLineClamp: 2,
                                WebkitBoxOrient: 'vertical',
                                lineHeight: 1.4
                              }}
                            >
                              {tmpl.bodyText || tmpl.rawComponents?.find((c: any) => c.type === 'BODY')?.text || 'Template Body'}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '4px' }}>
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    disabled={!selectedTemplate}
                    className="crm-primary-btn"
                  >
                    <span>Next: Variables &amp; Preview ›</span>
                  </button>
                </div>
              </div>
            )}

            {/* STEP 2: Map Dynamic Variables & Live Message Preview */}
            {step === 2 && selectedTemplate && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div className="crm-wizard-step2-grid">
                  {templateVars.length > 0 ? (
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px' }}>
                        <Sparkles size={15} color="#0E7490" />
                        <label style={{ fontSize: '0.84rem', fontWeight: 600, color: '#17212C' }}>
                          Map Dynamic Variables
                        </label>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxHeight: '300px', overflowY: 'auto' }}>
                        {templateVars.map(v => {
                          const mapping = variableMappings[v] || { source: 'name', customValue: '' };
                          return (
                            <div
                              key={v}
                              style={{
                                padding: '10px 12px',
                                borderRadius: '10px',
                                border: '1px solid #E5E7EB',
                                backgroundColor: '#F8FAFC'
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                                <span
                                  style={{
                                    fontSize: '0.76rem',
                                    fontWeight: 700,
                                    fontFamily: 'monospace',
                                    color: '#0E7490',
                                    backgroundColor: '#ECFEFF',
                                    padding: '2px 7px',
                                    borderRadius: '6px'
                                  }}
                                >
                                  {`{{${v}}}`}
                                </span>
                                <span style={{ fontSize: '0.7rem', color: '#667085' }}>Source Field</span>
                              </div>

                              <select
                                value={mapping.source}
                                onChange={e => {
                                  const src = e.target.value as any;
                                  setVariableMappings(prev => ({
                                    ...prev,
                                    [v]: { ...mapping, source: src }
                                  }));
                                }}
                                className="crm-form-input"
                                style={{ marginBottom: mapping.source === 'custom' ? '8px' : '0' }}
                              >
                                <option value="name">Customer Full Name</option>
                                <option value="company">Customer Company Name</option>
                                <option value="phone">Customer Phone Number</option>
                                <option value="custom">Custom Static Text...</option>
                              </select>

                              {mapping.source === 'custom' && (
                                <input
                                  type="text"
                                  value={mapping.customValue}
                                  onChange={e => {
                                    const val = e.target.value;
                                    setVariableMappings(prev => ({
                                      ...prev,
                                      [v]: { ...mapping, customValue: val }
                                    }));
                                  }}
                                  placeholder={`Enter text for {{${v}}}...`}
                                  className="crm-form-input"
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <div
                      style={{
                        padding: '20px',
                        backgroundColor: '#F8FAFC',
                        borderRadius: '12px',
                        border: '1px solid #E5E7EB',
                        textAlign: 'center',
                        color: '#667085'
                      }}
                    >
                      <CheckCircle2 size={26} color="#16A34A" style={{ margin: '0 auto 6px' }} />
                      <div style={{ fontWeight: 600, color: '#17212C', fontSize: '0.88rem' }}>No Variables Required</div>
                      <p style={{ margin: '4px 0 0', fontSize: '0.78rem' }}>
                        This template contains static content.
                      </p>
                    </div>
                  )}

                  {/* Clean WhatsApp Message Preview */}
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px' }}>
                      <Smartphone size={15} color="#0E7490" />
                      <label style={{ fontSize: '0.84rem', fontWeight: 600, color: '#17212C' }}>
                        Message Preview
                      </label>
                    </div>

                    <div
                      style={{
                        backgroundColor: '#F8FAFC',
                        borderRadius: '14px',
                        padding: '14px',
                        border: '1px solid #E5E7EB'
                      }}
                    >
                      <div
                        style={{
                          backgroundColor: '#DCF8C6',
                          borderRadius: '12px 12px 2px 12px',
                          padding: '11px 13px',
                          border: '1px solid rgba(22, 163, 74, 0.18)',
                          color: '#17212C'
                        }}
                      >
                        {selectedTemplate.headerType && selectedTemplate.headerType !== 'NONE' && (
                          selectedTemplate.headerType === 'IMAGE' ? (
                            <div style={{ marginBottom: '8px' }}>
                              <input
                                ref={broadcastHeaderFileInputRef}
                                type="file"
                                accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                                style={{ display: 'none' }}
                                onChange={e => {
                                  const picked = e.target.files?.[0];
                                  if (picked) void handleBroadcastHeaderUpload(picked);
                                  e.currentTarget.value = '';
                                }}
                              />
                              <div style={{ borderRadius: '8px', overflow: 'hidden', border: '1px solid rgba(15, 23, 42, 0.1)', backgroundColor: '#FFFFFF' }}>
                                <img
                                  src={broadcastHeaderUrl || resolveTemplateHeaderImageUrl(selectedTemplate) || 'https://hrms.businz.com/vrm-banner.png'}
                                  alt="Broadcast header"
                                  style={{ width: '100%', height: '130px', objectFit: 'cover', display: 'block' }}
                                />
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '6px', flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  disabled={uploadingBroadcastHeader}
                                  onClick={() => {
                                    if (broadcastHeaderFileInputRef.current) {
                                      broadcastHeaderFileInputRef.current.value = '';
                                      broadcastHeaderFileInputRef.current.click();
                                    }
                                  }}
                                  className="crm-btn-sm-outline"
                                  style={{ backgroundColor: '#FFFFFF', cursor: 'pointer' }}
                                >
                                  <ImageIcon size={12} />
                                  <span>{uploadingBroadcastHeader ? 'Uploading...' : 'Change Image'}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={uploadingBroadcastHeader}
                                  onClick={() => setShowBroadcastHeaderUrlInput(prev => !prev)}
                                  style={{
                                    border: 'none',
                                    background: 'transparent',
                                    color: '#0E7490',
                                    fontSize: '0.72rem',
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                    padding: '2px 4px'
                                  }}
                                >
                                  {showBroadcastHeaderUrlInput ? 'Hide URL' : 'Use URL'}
                                </button>
                              </div>
                              {showBroadcastHeaderUrlInput && (
                                <input
                                  type="url"
                                  className="crm-form-input"
                                  placeholder="https://example.com/banner.png"
                                  value={broadcastHeaderUrl}
                                  onChange={e => setBroadcastHeaderUrl(e.target.value)}
                                  style={{ marginTop: '6px', fontSize: '0.78rem', backgroundColor: '#FFFFFF' }}
                                />
                              )}
                              {broadcastHeaderError && (
                                <div style={{ marginTop: '4px', fontSize: '0.73rem', color: '#DC2626', fontWeight: 600 }}>
                                  {broadcastHeaderError}
                                </div>
                              )}
                            </div>
                          ) : (
                            <div
                              style={{
                                marginBottom: '6px',
                                fontWeight: 700,
                                color: '#17212C',
                                fontSize: '0.86rem'
                              }}
                            >
                              {selectedTemplate.headerType === 'TEXT'
                                ? selectedTemplate.headerContent || 'Template Header'
                                : `[${selectedTemplate.headerType} HEADER]`}
                            </div>
                          )
                        )}

                        <div
                          style={{
                            fontSize: '0.84rem',
                            color: '#17212C',
                            whiteSpace: 'pre-wrap',
                            lineHeight: 1.45
                          }}
                        >
                          {renderWhatsAppFormattedText(getPreviewBodyText())}
                        </div>

                        {selectedTemplate.footerText && (
                          <div style={{ marginTop: '6px', fontSize: '0.72rem', color: '#667085' }}>
                            {selectedTemplate.footerText}
                          </div>
                        )}

                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'flex-end',
                            gap: '4px',
                            marginTop: '4px',
                            fontSize: '0.68rem',
                            color: '#667085'
                          }}
                        >
                          <span>11:45 AM</span>
                          <CheckCheck size={13} color="#0284C7" />
                        </div>
                      </div>

                      {Array.isArray(selectedTemplate.buttons) && selectedTemplate.buttons.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', marginTop: '6px' }}>
                          {selectedTemplate.buttons.map((btn: any, bIdx: number) => (
                            <div
                              key={bIdx}
                              style={{
                                backgroundColor: '#FFFFFF',
                                padding: '7px',
                                borderRadius: '8px',
                                textAlign: 'center',
                                fontSize: '0.78rem',
                                color: '#0E7490',
                                fontWeight: 600,
                                border: '1px solid #E5E7EB'
                              }}
                            >
                              {btn.text || `Button ${bIdx + 1}`}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', marginTop: '4px' }}>
                  <button type="button" onClick={() => setStep(1)} className="crm-secondary-btn">
                    ‹ Back
                  </button>
                  <button type="button" onClick={() => setStep(3)} className="crm-primary-btn">
                    <span>Next: Target Audience ›</span>
                  </button>
                </div>
              </div>
            )}

            {/* STEP 3: Target Audience, Individual Person Picker & Consent Check */}
            {step === 3 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                {/* Target Audience Segment Selector */}
                <div>
                  <label className="crm-form-label" htmlFor="broadcast-audience-select">
                    Target Audience Segment
                  </label>
                  <select
                    id="broadcast-audience-select"
                    value={targetCategory}
                    onChange={e => setTargetCategory(e.target.value)}
                    disabled={isDispatching}
                    className="crm-form-input"
                    data-testid="broadcast-audience-select"
                  >
                    <option value="All">All Contacts</option>
                    <option value="Employees">Employees Only</option>
                    <option value="Customers">Customers Only</option>
                    <option value="Scanned Contacts">Scanned Business Cards Only</option>
                    <option value="Others">Others</option>
                  </select>
                </div>

                {/* Compact Selection & Consent Summary */}
                <div className="crm-audience-summary-grid">
                  <div className="crm-audience-stat selected" data-testid="broadcast-selected-count">
                    <div className="crm-audience-stat-label">Selected to Send</div>
                    <div className="crm-audience-stat-value">{selectedEligibleContacts.length}</div>
                  </div>
                  <div className="crm-audience-stat eligible" data-testid="broadcast-eligible-count">
                    <div className="crm-audience-stat-label">Eligible (Opted In)</div>
                    <div className="crm-audience-stat-value">{eligibleContacts.length}</div>
                  </div>
                  <div className="crm-audience-stat excluded" data-testid="broadcast-excluded-count">
                    <div className="crm-audience-stat-label">Excluded (Unconsented)</div>
                    <div className="crm-audience-stat-value">{excludedContacts.length}</div>
                  </div>
                </div>

                {/* Interactive Recipient Picker (Search + Select All / Deselect All + Per-Person Checkboxes) */}
                <div className="crm-recipient-picker-card" data-testid="broadcast-recipient-picker">
                  <div className="crm-recipient-picker-header">
                    <div className="crm-recipient-picker-title">
                      <Users size={15} color="#0E7490" />
                      <span>
                        Select Recipients ({selectedEligibleContacts.length} of {eligibleContacts.length})
                      </span>
                    </div>

                    <div className="crm-recipient-picker-actions">
                      <button
                        type="button"
                        onClick={handleSelectAllVisible}
                        disabled={isDispatching || filteredEligibleContacts.length === 0 || allVisibleSelected}
                        className="crm-recipient-bulk-btn primary"
                        data-testid="broadcast-select-all-btn"
                      >
                        <CheckSquare size={13} />
                        <span>
                          {recipientSearch.trim()
                            ? `Select Filtered (${filteredEligibleContacts.length})`
                            : `Select All (${eligibleContacts.length})`}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={handleDeselectAllVisible}
                        disabled={isDispatching || selectedEligibleContacts.length === 0}
                        className="crm-recipient-bulk-btn"
                        data-testid="broadcast-deselect-all-btn"
                      >
                        <Square size={13} />
                        <span>{recipientSearch.trim() ? 'Clear Filtered' : 'Deselect All'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Recipient Search */}
                  <div className="crm-recipient-search-wrap">
                    <Search size={14} className="crm-recipient-search-icon" />
                    <input
                      type="text"
                      value={recipientSearch}
                      onChange={e => setRecipientSearch(e.target.value)}
                      disabled={isDispatching}
                      placeholder="Search person by name, phone, company, designation..."
                      className="crm-recipient-search-input"
                      data-testid="broadcast-recipient-search"
                    />
                    {recipientSearch && (
                      <button
                        type="button"
                        onClick={() => setRecipientSearch('')}
                        aria-label="Clear recipient search"
                        className="crm-recipient-search-clear"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>

                  {/* Eligible Contacts Checklist */}
                  <div className="crm-recipient-list" data-testid="broadcast-recipient-list">
                    {loadingAudience ? (
                      <div className="crm-recipient-empty">
                        <RefreshCw size={15} className="animate-spin" color="#0E7490" />
                        <span>Loading audience contacts...</span>
                      </div>
                    ) : filteredEligibleContacts.length === 0 ? (
                      <div className="crm-recipient-empty">
                        <AlertCircle size={16} color="#94A3B8" />
                        <span>
                          {eligibleContacts.length === 0
                            ? 'No opted-in contacts found in this segment.'
                            : 'No matching contacts found for your search.'}
                        </span>
                      </div>
                    ) : (
                      filteredEligibleContacts.map(contact => {
                        const isChecked = selectedContactIds.has(contact.id);
                        const metaParts = [contact.category, contact.designation, contact.companyName]
                          .filter(Boolean)
                          .slice(0, 2);

                        return (
                          <label
                            key={contact.id}
                            className={`crm-recipient-row ${isChecked ? 'selected' : ''}`}
                            data-testid={`broadcast-recipient-row-${contact.id}`}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              disabled={isDispatching}
                              onChange={() => handleToggleContact(contact.id)}
                              style={{ accentColor: '#0E7490', width: '16px', height: '16px', cursor: 'pointer', flexShrink: 0 }}
                            />
                            <div className="crm-recipient-avatar" aria-hidden="true">
                              {getInitials(contact.name)}
                            </div>
                            <div className="crm-recipient-info">
                              <div className="crm-recipient-name-row">
                                <span className="crm-recipient-name">{contact.name || contact.phone}</span>
                                <span className="crm-recipient-phone">{contact.phone}</span>
                              </div>
                              {metaParts.length > 0 && (
                                <div className="crm-recipient-meta">{metaParts.join(' • ')}</div>
                              )}
                            </div>
                            <span className="crm-recipient-consent-pill opted-in">
                              <ShieldCheck size={11} />
                              <span>Opted In</span>
                            </span>
                          </label>
                        );
                      })
                    )}
                  </div>

                  {/* Collapsible Excluded (Unconsented) Transparency Section */}
                  {excludedContacts.length > 0 && (
                    <div className="crm-recipient-excluded-wrap">
                      <button
                        type="button"
                        onClick={() => setShowExcludedList(prev => !prev)}
                        className="crm-recipient-excluded-toggle"
                        data-testid="broadcast-excluded-toggle"
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                          <ShieldAlert size={13} color="#DC2626" />
                          <span>
                            {excludedContacts.length} unconsented {excludedContacts.length === 1 ? 'contact' : 'contacts'} automatically excluded
                          </span>
                        </span>
                        {showExcludedList ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      </button>

                      {showExcludedList && (
                        <div className="crm-recipient-excluded-list">
                          {excludedContacts.map(contact => (
                            <div key={contact.id} className="crm-recipient-row excluded">
                              <input
                                type="checkbox"
                                checked={false}
                                disabled
                                aria-label={`${contact.name} excluded (unconsented)`}
                                style={{ width: '15px', height: '15px', flexShrink: 0 }}
                              />
                              <div className="crm-recipient-info">
                                <div className="crm-recipient-name-row">
                                  <span className="crm-recipient-name">{contact.name || contact.phone}</span>
                                  <span className="crm-recipient-phone">{contact.phone}</span>
                                </div>
                              </div>
                              <span className="crm-recipient-consent-pill excluded">
                                {contact.consentStatus || 'Unknown'}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {isDispatching && (
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: '10px',
                      backgroundColor: '#FEF3C7',
                      border: '1px solid #FDE68A',
                      fontSize: '0.82rem',
                      color: '#92400E',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px'
                    }}
                  >
                    <RefreshCw size={15} className="animate-spin" />
                    <span>{dispatchProgress}</span>
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', marginTop: '4px' }}>
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    disabled={isDispatching}
                    className="crm-secondary-btn"
                  >
                    ‹ Back
                  </button>

                  <button
                    type="button"
                    onClick={handleDispatchBroadcast}
                    disabled={isDispatching || selectedEligibleContacts.length === 0}
                    className="crm-primary-btn"
                    data-testid="broadcast-send-btn"
                    style={{
                      backgroundColor: selectedEligibleContacts.length > 0 && !isDispatching ? '#16A34A' : '#E5E7EB',
                      color: selectedEligibleContacts.length > 0 && !isDispatching ? '#FFFFFF' : '#94A3B8'
                    }}
                  >
                    <Send size={15} />
                    <span>
                      {isDispatching
                        ? 'Sending...'
                        : `Send Broadcast (${selectedEligibleContacts.length})`}
                    </span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Broadcast Delivery Report Modal (Clickable Recipients / Sent / Delivered / Read / Failed) */}
      {detailBroadcast && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="broadcast-recipients-modal-title"
          onClick={closeBroadcastDetails}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1200,
            background: 'rgba(15, 23, 42, 0.48)',
            backdropFilter: 'blur(6px)',
            WebkitBackdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px'
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            className="crm-broadcast-report-modal"
          >
            {/* Modal Header */}
            <div className="crm-broadcast-report-header">
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <h3 id="broadcast-recipients-modal-title" className="crm-broadcast-report-title">
                    {detailBroadcast.name || detailBroadcast.campaignName || 'Broadcast Report'}
                  </h3>
                  {renderStatusPill(detailBroadcast.status)}
                </div>
                <div className="crm-broadcast-report-subtitle">
                  <span className="crm-broadcast-report-tmpl">{detailBroadcast.templateName}</span>
                  <span>•</span>
                  <span>
                    {detailBroadcast.createdAt
                      ? new Date(detailBroadcast.createdAt).toLocaleString([], {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit'
                        })
                      : '—'}
                  </span>
                </div>
              </div>

              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={handleDownloadBroadcastExcel}
                  disabled={detailLoading || exportingReport || filteredDetailRecipients.length === 0}
                  className="crm-icon-btn bordered crm-download-excel-icon-btn"
                  title={`Download ${detailTab === 'all' ? 'all' : detailTab} recipients as Excel (.xlsx)`}
                  aria-label="Download Excel"
                >
                  <Download size={15} />
                </button>
                <button
                  type="button"
                  onClick={() => openBroadcastDetails(detailBroadcast, detailTab)}
                  disabled={detailLoading}
                  className="crm-icon-btn bordered"
                  title="Refresh delivery statuses"
                  aria-label="Refresh delivery statuses"
                >
                  <RefreshCw size={14} className={detailLoading ? 'animate-spin' : ''} />
                </button>
                <button
                  type="button"
                  onClick={closeBroadcastDetails}
                  className="crm-icon-btn bordered"
                  aria-label="Close delivery report"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            {/* Clickable Status Filter Tabs */}
            <div className="crm-broadcast-report-tabs" role="tablist" aria-label="Filter broadcast recipients by status">
              {(
                [
                  { id: 'all', label: 'All Recipients', count: detailTabCounts.all, tone: 'neutral' },
                  { id: 'sent', label: 'Sent', count: detailTabCounts.sent, tone: 'sent' },
                  { id: 'delivered', label: 'Delivered', count: detailTabCounts.delivered, tone: 'delivered' },
                  { id: 'read', label: 'Read', count: detailTabCounts.read, tone: 'read' },
                  { id: 'failed', label: 'Failed', count: detailTabCounts.failed, tone: 'failed' },
                ] as const
              ).map(tab => {
                const isActive = detailTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setDetailTab(tab.id)}
                    className={`crm-report-tab-btn tone-${tab.tone} ${isActive ? 'active' : ''}`}
                  >
                    <span>{tab.label}</span>
                    <span className="crm-report-tab-count">{tab.count}</span>
                  </button>
                );
              })}
            </div>

            {/* Search Bar */}
            <div className="crm-broadcast-report-search-row">
              <div className="crm-search-box" style={{ flex: 1 }}>
                <Search size={15} className="crm-search-icon" />
                <input
                  type="text"
                  placeholder="Search by contact name, phone number, company, or failure reason..."
                  value={detailSearch}
                  onChange={e => setDetailSearch(e.target.value)}
                  className="crm-search-input"
                />
                {detailSearch && (
                  <button
                    type="button"
                    onClick={() => setDetailSearch('')}
                    className="crm-search-clear"
                    aria-label="Clear recipient search"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
              <div className="crm-broadcast-report-showing">
                Showing <strong>{filteredDetailRecipients.length}</strong> of{' '}
                <strong>{detailTabCounts[detailTab]}</strong>
              </div>
            </div>

            {/* Recipient List Body */}
            <div className="crm-broadcast-report-body">
              {detailLoading ? (
                <div className="crm-broadcast-report-empty">
                  <RefreshCw size={22} className="animate-spin" style={{ color: '#0E7490', marginBottom: '8px' }} />
                  <div>Loading recipient delivery breakdown...</div>
                </div>
              ) : detailError ? (
                <div className="crm-broadcast-report-empty" style={{ color: '#B91C1C' }}>
                  <AlertCircle size={22} style={{ marginBottom: '8px' }} />
                  <div>{detailError}</div>
                </div>
              ) : filteredDetailRecipients.length === 0 ? (
                <div className="crm-broadcast-report-empty">
                  <Users size={24} style={{ opacity: 0.4, marginBottom: '8px' }} />
                  <div style={{ fontWeight: 600, color: '#1E293B' }}>
                    {detailRecipients.length === 0
                      ? 'No recipient delivery logs recorded'
                      : `No ${detailTab === 'all' ? '' : `${detailTab} `}recipients match this filter`}
                  </div>
                  <div style={{ fontSize: '0.8rem', color: '#64748B', marginTop: '4px' }}>
                    {detailSearch.trim()
                      ? 'Try clearing the search query or selecting another status tab.'
                      : 'Delivery, read, and failure statuses update automatically as Meta webhooks arrive.'}
                  </div>
                </div>
              ) : (
                <div className="crm-broadcast-recipient-list">
                  {filteredDetailRecipients.map(r => {
                    const displayName = r.contactName || r.phone || 'Unknown Contact';
                    const errText = formatRecipientErrorSummary(r.errorMessage);
                    const timeLabel = r.readAt
                      ? `Read ${formatRecipientTimestamp(r.readAt)}`
                      : r.deliveredAt
                      ? `Delivered ${formatRecipientTimestamp(r.deliveredAt)}`
                      : r.sentAt
                      ? `Sent ${formatRecipientTimestamp(r.sentAt)}`
                      : formatRecipientTimestamp(r.createdAt);

                    return (
                      <div key={r.id} className="crm-broadcast-recipient-row">
                        <div className="crm-broadcast-recipient-main">
                          <div className="crm-broadcast-recipient-avatar">
                            {getInitials(displayName)}
                          </div>
                          <div className="crm-broadcast-recipient-info">
                            <div className="crm-broadcast-recipient-name-row">
                              <span className="crm-broadcast-recipient-name">{displayName}</span>
                              {r.category && (
                                <span className="crm-subtle-pill" style={{ fontSize: '0.68rem', padding: '1px 7px' }}>
                                  {r.category}
                                </span>
                              )}
                            </div>
                            <div className="crm-broadcast-recipient-meta">
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                <Phone size={11} />
                                {r.phone}
                              </span>
                              {r.companyName && (
                                <>
                                  <span>•</span>
                                  <span>{r.companyName}</span>
                                </>
                              )}
                              <span>•</span>
                              <span>{timeLabel}</span>
                            </div>
                            {errText && (
                              <div className="crm-broadcast-recipient-error">
                                <AlertCircle size={13} style={{ flexShrink: 0, marginTop: '1px' }} />
                                <span>{errText}</span>
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="crm-broadcast-recipient-right">
                          {renderRecipientStatusBadge(r.status)}
                          {onOpenChat && r.contactId && (
                            <button
                              type="button"
                              onClick={() => {
                                const targetId = r.contactId;
                                closeBroadcastDetails();
                                onOpenChat(targetId);
                              }}
                              className="crm-btn-sm-outline"
                              title={`Open WhatsApp chat with ${displayName}`}
                            >
                              <MessageSquare size={12} />
                              <span>Chat</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
