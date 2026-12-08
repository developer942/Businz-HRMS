/**
 * WhatsApp CRM Template Manager for BUSINZ HRMS
 * Live Meta Cloud API Template Synchronization, Template Creator & Management
 * Portions adapted from wacrm (https://github.com/ArnasDon/wacrm)
 * Copyright (c) 2026 Arnas Donauskas - MIT License
 */

import React, { useState, useEffect, useRef } from 'react';
import {
  FileText,
  Search,
  RefreshCw,
  Plus,
  Copy,
  Edit2,
  Trash2,
  Send,
  ExternalLink,
  ShieldAlert,
  Phone,
  X,
  AlertCircle,
  CheckCircle2,
  Image as ImageIcon,
  UploadCloud
} from 'lucide-react';
import { crmService, resolveTemplateHeaderImageUrl, readFileAsDataUrl } from '../../../services/crmService';
import { renderWhatsAppFormattedText } from '../../../utils/whatsappFormatting';
import type { CrmTemplate, CrmTemplateStatus } from '../../../types/crm';
import { CrmTemplateEditorModal } from './CrmTemplateEditorModal';

export const CrmTemplateManager: React.FC = () => {
  const [templates, setTemplates] = useState<CrmTemplate[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [submittingCardId, setSubmittingCardId] = useState<string | null>(null);
  const [deletingCardId, setDeletingCardId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CrmTemplate | null>(null);
  const [deleteModalError, setDeleteModalError] = useState<{
    message: string;
    canForceLocalDelete?: boolean;
  } | null>(null);
  const [actionAlert, setActionAlert] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Modal State
  const [isEditorOpen, setIsEditorOpen] = useState<boolean>(false);
  const [editingTemplate, setEditingTemplate] = useState<CrmTemplate | null>(null);

  // Change Header Image Modal State (works on Approved, Pending, Draft, Rejected IMAGE templates)
  const [headerImageTarget, setHeaderImageTarget] = useState<CrmTemplate | null>(null);
  const [headerImageMode, setHeaderImageMode] = useState<'upload' | 'url'>('upload');
  const [headerImagePreview, setHeaderImagePreview] = useState<string>('');
  const [headerImageUrlInput, setHeaderImageUrlInput] = useState<string>('');
  const [headerImageFile, setHeaderImageFile] = useState<File | null>(null);
  const [headerImageError, setHeaderImageError] = useState<string | null>(null);
  const [savingHeaderImage, setSavingHeaderImage] = useState<boolean>(false);
  const headerFileInputRef = useRef<HTMLInputElement>(null);

  const handleOpenHeaderImageModal = (tmpl: CrmTemplate) => {
    const currentUrl = resolveTemplateHeaderImageUrl(tmpl) || '';
    setHeaderImageTarget(tmpl);
    setHeaderImageMode('upload');
    setHeaderImagePreview(currentUrl);
    setHeaderImageUrlInput(currentUrl);
    setHeaderImageFile(null);
    setHeaderImageError(null);
  };

  const handlePickHeaderImageFile = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      setHeaderImageError('Please select a valid PNG, JPG, or WEBP image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setHeaderImageError('Image exceeds maximum allowed size of 5 MB.');
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setHeaderImageFile(file);
      setHeaderImagePreview(dataUrl);
      setHeaderImageError(null);
    } catch {
      setHeaderImageError('Failed to read the selected image file.');
    }
  };

  const handleSaveHeaderImage = async () => {
    if (!headerImageTarget || savingHeaderImage) return;
    setHeaderImageError(null);

    if (headerImageMode === 'upload') {
      if (!headerImageFile) {
        setHeaderImageError('Please select a new image file first.');
        return;
      }
    } else {
      const trimmed = headerImageUrlInput.trim();
      if (!trimmed || !/^https?:\/\//i.test(trimmed)) {
        setHeaderImageError('Please enter a valid public https:// image URL.');
        return;
      }
    }

    setSavingHeaderImage(true);
    try {
      let updated: CrmTemplate;
      if (headerImageMode === 'upload' && headerImageFile) {
        const dataUrl = headerImagePreview.startsWith('data:')
          ? headerImagePreview
          : await readFileAsDataUrl(headerImageFile);
        updated = await crmService.updateTemplateHeaderMedia(headerImageTarget.id, {
          dataUrl,
          filename: headerImageFile.name,
          mimeType: headerImageFile.type,
        });
      } else {
        updated = await crmService.updateTemplateHeaderMedia(headerImageTarget.id, {
          headerUrl: headerImageUrlInput.trim(),
        });
      }

      setTemplates(prev => prev.map(t => (t.id === updated.id ? updated : t)));
      setActionAlert({
        type: 'success',
        message: `Header image updated for "${updated.name}". New sends and broadcasts will use this image.`
      });
      setHeaderImageTarget(null);
    } catch (err: any) {
      setHeaderImageError(err?.message || 'Failed to update template header image.');
    } finally {
      setSavingHeaderImage(false);
    }
  };

  useEffect(() => {
    loadTemplates();
  }, [categoryFilter, statusFilter]);

  const loadTemplates = async (options?: { skipAutoSync?: boolean }) => {
    setLoading(true);
    try {
      const data = await crmService.getTemplates({
        category: categoryFilter === 'ALL' ? undefined : categoryFilter,
        status: statusFilter === 'ALL' ? undefined : statusFilter,
        search: searchQuery || undefined,
        skipAutoSync: options?.skipAutoSync
      });
      setTemplates(data);
    } catch (err) {
      console.error('Failed to load templates:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleSyncMeta = async () => {
    setSyncing(true);
    setActionAlert(null);
    try {
      const updated = await crmService.syncMetaTemplates();
      setTemplates(updated);
      setActionAlert({
        type: 'success',
        message: `Successfully synchronized ${updated.length} templates with Meta Cloud API.`
      });
    } catch (err: any) {
      setActionAlert({
        type: 'error',
        message: `Sync Failed: ${err.message || 'Error connecting to Meta'}`
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleSaveDraft = async (payload: Partial<CrmTemplate>) => {
    await crmService.saveTemplateDraft(payload);
    loadTemplates();
  };

  const handleSubmitToMeta = async (payload: Partial<CrmTemplate>) => {
    const saved = await crmService.saveTemplateDraft(payload);
    await crmService.submitTemplateToMeta(saved.id);
    loadTemplates();
  };

  const handleDuplicate = async (tmpl: CrmTemplate) => {
    try {
      const duplicated = await crmService.duplicateTemplate(tmpl.id);
      await loadTemplates({ skipAutoSync: true });
      setEditingTemplate(duplicated);
      setIsEditorOpen(true);
    } catch (err: any) {
      setActionAlert({
        type: 'error',
        message: `Failed to duplicate template "${tmpl.name}": ${err?.message || 'Unexpected error'}`
      });
    }
  };

  const handleOpenDeleteModal = (tmpl: CrmTemplate) => {
    setActionAlert(null);
    setDeleteModalError(null);
    setDeleteTarget(tmpl);
  };

  const handleConfirmDelete = async (localOnly = false) => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeletingCardId(target.id);
    setDeleteModalError(null);
    setActionAlert(null);

    try {
      const result = await crmService.deleteTemplate(target.id, { localOnly });
      const targetNameLower = String(target.name || '').toLowerCase().trim();
      setTemplates(prev =>
        prev.filter(item => {
          if (item.id === target.id) return false;
          if (result.deletedByName && String(item.name || '').toLowerCase().trim() === targetNameLower) {
            return false;
          }
          return true;
        })
      );
      setDeleteTarget(null);
      setDeleteModalError(null);
      setActionAlert({
        type: 'success',
        message: result.message || `Template "${target.name}" deleted successfully.`
      });
      await loadTemplates({ skipAutoSync: true });
    } catch (err: any) {
      const message = err?.message || `Failed to delete template "${target.name}".`;
      setDeleteModalError({
        message,
        canForceLocalDelete: Boolean(err?.canForceLocalDelete)
      });
      setActionAlert({
        type: 'error',
        message: `Delete Failed: ${message}`
      });
    } finally {
      setDeletingCardId(null);
    }
  };

  const handleOpenCreateModal = () => {
    setEditingTemplate(null);
    setIsEditorOpen(true);
  };

  const handleOpenEditModal = (tmpl: CrmTemplate) => {
    setEditingTemplate(tmpl);
    setIsEditorOpen(true);
  };

  const filteredTemplates = templates.filter(t => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return t.name.toLowerCase().includes(q) || t.bodyText.toLowerCase().includes(q);
  });

  const getStatusBadge = (status: CrmTemplateStatus) => {
    switch (status) {
      case 'DRAFT':
        return { label: 'Draft', cls: 'status-draft' };
      case 'PENDING':
        return { label: 'Pending Review', cls: 'status-pending' };
      case 'APPROVED':
        return { label: 'Approved', cls: 'status-approved' };
      case 'REJECTED':
        return { label: 'Rejected', cls: 'status-rejected' };
      case 'PAUSED':
        return { label: 'Paused', cls: 'status-paused' };
      case 'DISABLED':
        return { label: 'Disabled', cls: 'status-disabled' };
      default:
        return { label: status, cls: 'status-draft' };
    }
  };

  const categories = [
    { key: 'ALL', label: 'All' },
    { key: 'MARKETING', label: 'Marketing' },
    { key: 'UTILITY', label: 'Utility' },
    { key: 'AUTHENTICATION', label: 'Authentication' }
  ];

  return (
    <div className="crm-surface-card">
      {/* Compact Unified Toolbar */}
      <div className="crm-templates-toolbar">
        <div className="crm-templates-toolbar-top">
          <div className="crm-templates-title-group">
            <h3 className="crm-section-heading">WhatsApp Templates</h3>
            <span className="crm-toolbar-count-pill">{filteredTemplates.length}</span>
          </div>

          <div className="crm-toolbar-actions">
            <button
              type="button"
              onClick={handleSyncMeta}
              disabled={syncing}
              className="crm-btn-secondary"
              title="Sync Meta Cloud API Templates"
            >
              <RefreshCw size={15} className={syncing ? 'animate-spin' : ''} />
              <span>{syncing ? 'Syncing...' : 'Sync Meta'}</span>
            </button>

            <button
              type="button"
              onClick={handleOpenCreateModal}
              className="crm-btn-primary"
            >
              <Plus size={16} />
              <span>Create Template</span>
            </button>
          </div>
        </div>

        <div className="crm-templates-toolbar-filters">
          <div className="crm-filter-chips" role="tablist" aria-label="Template Categories">
            {categories.map(cat => (
              <button
                key={cat.key}
                type="button"
                onClick={() => setCategoryFilter(cat.key)}
                className={`crm-chip ${categoryFilter === cat.key ? 'active' : ''}`}
              >
                {cat.label}
              </button>
            ))}
          </div>

          <div className="crm-templates-search-controls">
            <select
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              className="crm-select-compact"
              aria-label="Filter by template status"
            >
              <option value="ALL">All Statuses</option>
              <option value="DRAFT">Drafts</option>
              <option value="PENDING">Pending</option>
              <option value="APPROVED">Approved</option>
              <option value="REJECTED">Rejected</option>
              <option value="PAUSED">Paused</option>
              <option value="DISABLED">Disabled</option>
            </select>

            <div className="crm-search-box crm-templates-search">
              <Search size={15} className="crm-search-icon" />
              <input
                type="text"
                placeholder="Search templates..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && loadTemplates()}
                className="crm-search-input"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="crm-search-clear"
                  aria-label="Clear search"
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Action Notification Alert Banner */}
      {actionAlert && (
        <div
          className={actionAlert.type === 'success' ? 'crm-editor-submission-success' : 'crm-editor-submission-error'}
          style={{ margin: '14px 16px 0 16px' }}
        >
          {actionAlert.type === 'success' ? (
            <CheckCircle2 size={16} style={{ flexShrink: 0 }} />
          ) : (
            <AlertCircle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
          )}
          <div style={{ flex: 1 }}>{actionAlert.message}</div>
          <button
            type="button"
            onClick={() => setActionAlert(null)}
            style={{
              border: 'none',
              background: 'transparent',
              color: 'inherit',
              cursor: 'pointer',
              padding: '2px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              opacity: 0.75
            }}
            aria-label="Dismiss alert"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Templates Content */}
      {loading ? (
        <div className="crm-empty-inline">Loading templates...</div>
      ) : filteredTemplates.length === 0 ? (
        <div className="crm-empty-inline crm-empty-compact">
          <div className="crm-empty-icon-circle">
            <FileText size={22} />
          </div>
          <h4>No Templates Found</h4>
          <p>Create a Meta WhatsApp template with dynamic variables, headers, and quick-reply buttons.</p>
          <button
            type="button"
            onClick={handleOpenCreateModal}
            className="crm-btn-primary"
            style={{ marginTop: '8px' }}
          >
            <Plus size={15} />
            <span>Create Template</span>
          </button>
        </div>
      ) : (
        <div className="crm-templates-list-grid">
          {filteredTemplates.map(tmpl => {
            const badge = getStatusBadge(tmpl.status);

            return (
              <div key={tmpl.id || tmpl.name} className="crm-template-card">
                <div className="crm-template-card-top">
                  <div className="crm-template-meta">
                    <h4 className="crm-template-name">{tmpl.name}</h4>
                    <div className="crm-template-submeta">
                      <span>{tmpl.category}</span>
                      <span>•</span>
                      <span>{tmpl.language.toUpperCase()}</span>
                    </div>
                  </div>

                  <span className={`crm-template-status-pill ${badge.cls}`}>
                    {badge.label}
                  </span>
                </div>

                {tmpl.status === 'REJECTED' && tmpl.rejectionReason && (
                  <div className="crm-template-rejection">
                    <ShieldAlert size={14} />
                    <span><strong>Rejected:</strong> {tmpl.rejectionReason}</span>
                  </div>
                )}

                <div className="crm-template-preview-box">
                  {tmpl.headerType && tmpl.headerType !== 'NONE' && (
                    tmpl.headerType === 'IMAGE' ? (
                      <div
                        style={{
                          marginBottom: '8px',
                          borderRadius: '8px',
                          overflow: 'hidden',
                          border: '1px solid #E2E8F0',
                          backgroundColor: '#F8FAFC',
                          maxHeight: '132px',
                        }}
                      >
                        <img
                          src={resolveTemplateHeaderImageUrl(tmpl) || 'https://hrms.businz.com/vrm-banner.png'}
                          alt={`${tmpl.name} header`}
                          style={{ width: '100%', height: '132px', objectFit: 'cover', display: 'block' }}
                        />
                      </div>
                    ) : (
                      <div className="crm-template-preview-header">
                        {tmpl.headerType === 'TEXT' ? tmpl.headerContent : `[${tmpl.headerType} Header]`}
                      </div>
                    )
                  )}

                  <div className="crm-template-preview-body">
                    {renderWhatsAppFormattedText(tmpl.bodyText)}
                  </div>

                  {tmpl.footerText && (
                    <div className="crm-template-preview-footer">
                      {tmpl.footerText}
                    </div>
                  )}

                  {tmpl.buttons && tmpl.buttons.length > 0 && (
                    <div className="crm-template-preview-buttons">
                      {tmpl.buttons.map((b, idx) => (
                        <div key={idx} className="crm-template-preview-btn">
                          {b.type === 'URL' && <ExternalLink size={11} />}
                          {b.type === 'PHONE_NUMBER' && <Phone size={11} />}
                          <span>{b.text}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="crm-template-card-actions">
                  <div className="crm-template-primary-actions">
                    {(tmpl.status === 'DRAFT' || tmpl.status === 'REJECTED') && (
                      <button
                        type="button"
                        disabled={submittingCardId === tmpl.id}
                        onClick={async () => {
                          if (window.confirm(`Submit "${tmpl.name}" to Meta Cloud API for official review?`)) {
                            setSubmittingCardId(tmpl.id);
                            setActionAlert(null);
                            try {
                              await crmService.submitTemplateToMeta(tmpl.id);
                              await loadTemplates();
                              setActionAlert({
                                type: 'success',
                                message: `Template "${tmpl.name}" submitted to Meta for review successfully!`
                              });
                            } catch (err: any) {
                              setActionAlert({
                                type: 'error',
                                message: `Submission Failed for "${tmpl.name}": ${err.message}`
                              });
                            } finally {
                              setSubmittingCardId(null);
                            }
                          }
                        }}
                        className="crm-btn-sm-primary"
                      >
                        {submittingCardId === tmpl.id ? (
                          <>
                            <span className="crm-spinner-sm" />
                            <span>Submitting...</span>
                          </>
                        ) : (
                          <>
                            <Send size={12} />
                            <span>Submit to Meta</span>
                          </>
                        )}
                      </button>
                    )}

                    {(tmpl.status === 'DRAFT' || tmpl.status === 'REJECTED') && (
                      <button
                        type="button"
                        onClick={() => handleOpenEditModal(tmpl)}
                        className="crm-btn-sm-outline"
                      >
                        <Edit2 size={12} />
                        <span>Edit</span>
                      </button>
                    )}

                    {tmpl.headerType === 'IMAGE' && (
                      <button
                        type="button"
                        onClick={() => handleOpenHeaderImageModal(tmpl)}
                        className="crm-btn-sm-outline"
                        title="Change Header Image"
                      >
                        <ImageIcon size={12} />
                        <span>Change Image</span>
                      </button>
                    )}
                  </div>

                  <div className="crm-template-icon-actions">
                    <button
                      type="button"
                      onClick={() => handleDuplicate(tmpl)}
                      className="crm-row-action-btn"
                      title="Duplicate Template"
                    >
                      <Copy size={14} />
                    </button>
                    <button
                      type="button"
                      disabled={deletingCardId === tmpl.id}
                      onClick={() => handleOpenDeleteModal(tmpl)}
                      className="crm-row-action-btn danger"
                      title="Delete Template"
                      aria-label={`Delete template ${tmpl.name}`}
                    >
                      {deletingCardId === tmpl.id ? (
                        <span className="crm-spinner-sm" />
                      ) : (
                        <Trash2 size={14} />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Template Editor Modal */}
      {isEditorOpen && (
        <CrmTemplateEditorModal
          isOpen={isEditorOpen}
          initialTemplate={editingTemplate}
          onClose={() => setIsEditorOpen(false)}
          onSaveDraft={handleSaveDraft}
          onSubmitToMeta={handleSubmitToMeta}
        />
      )}

      {/* Change Header Image Modal */}
      {headerImageTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="change-header-image-modal-title"
          onClick={() => {
            if (!savingHeaderImage) setHeaderImageTarget(null);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1200,
            background: 'rgba(15, 23, 42, 0.45)',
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
            style={{
              width: '100%',
              maxWidth: '480px',
              background: '#FFFFFF',
              borderRadius: '20px',
              border: '1px solid #E7ECF3',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.12), 0 8px 10px -6px rgba(0, 0, 0, 0.04)',
              padding: '22px 24px',
              display: 'flex',
              flexDirection: 'column',
              gap: '16px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div
                  style={{
                    width: '40px',
                    height: '40px',
                    borderRadius: '12px',
                    background: '#ECFEFF',
                    color: '#0E7490',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0
                  }}
                >
                  <ImageIcon size={19} />
                </div>
                <div>
                  <h4
                    id="change-header-image-modal-title"
                    style={{ margin: 0, fontSize: '1.02rem', fontWeight: 700, color: '#1E293B' }}
                  >
                    Change Header Image
                  </h4>
                  <p style={{ margin: '2px 0 0 0', fontSize: '0.8rem', color: '#64748B' }}>
                    {headerImageTarget.name} • {headerImageTarget.language.toUpperCase()}
                  </p>
                </div>
              </div>

              <button
                type="button"
                disabled={savingHeaderImage}
                onClick={() => setHeaderImageTarget(null)}
                className="crm-row-action-btn"
                aria-label="Close modal"
              >
                <X size={15} />
              </button>
            </div>

            {/* Live Image Preview */}
            <div
              style={{
                borderRadius: '12px',
                overflow: 'hidden',
                border: '1px solid #E2E8F0',
                backgroundColor: '#F8FAFC',
                height: '180px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              {headerImagePreview ? (
                <img
                  src={headerImagePreview}
                  alt="Header preview"
                  style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                />
              ) : (
                <span style={{ fontSize: '0.82rem', color: '#64748B' }}>No image selected</span>
              )}
            </div>

            {/* Upload vs Direct URL Switcher */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
              <span style={{ fontSize: '0.82rem', fontWeight: 600, color: '#334155' }}>Image Source</span>
              <div className="crm-segmented-mini">
                <button
                  type="button"
                  onClick={() => {
                    setHeaderImageMode('upload');
                    setHeaderImageError(null);
                  }}
                  className={headerImageMode === 'upload' ? 'active' : ''}
                >
                  Upload File
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setHeaderImageMode('url');
                    setHeaderImageError(null);
                  }}
                  className={headerImageMode === 'url' ? 'active' : ''}
                >
                  Direct URL
                </button>
              </div>
            </div>

            {headerImageMode === 'upload' ? (
              <div>
                <input
                  ref={headerFileInputRef}
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                  style={{ display: 'none' }}
                  onChange={e => {
                    const picked = e.target.files?.[0];
                    if (picked) void handlePickHeaderImageFile(picked);
                    e.currentTarget.value = '';
                  }}
                />
                <button
                  type="button"
                  disabled={savingHeaderImage}
                  onClick={() => {
                    if (headerFileInputRef.current) {
                      headerFileInputRef.current.value = '';
                      headerFileInputRef.current.click();
                    }
                  }}
                  className="crm-btn-secondary"
                  style={{ width: '100%', justifyContent: 'center', padding: '10px 14px' }}
                >
                  <UploadCloud size={15} />
                  <span>{headerImageFile ? `Selected: ${headerImageFile.name}` : 'Choose New Image (PNG, JPG, WEBP • Max 5MB)'}</span>
                </button>
              </div>
            ) : (
              <div>
                <input
                  type="url"
                  className="crm-form-input"
                  placeholder="https://example.com/banner.png"
                  value={headerImageUrlInput}
                  onChange={e => {
                    const nextVal = e.target.value;
                    setHeaderImageUrlInput(nextVal);
                    if (/^https?:\/\//i.test(nextVal.trim())) {
                      setHeaderImagePreview(nextVal.trim());
                    }
                    setHeaderImageError(null);
                  }}
                />
              </div>
            )}

            {headerImageError && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: '10px',
                  background: '#FEF2F2',
                  border: '1px solid #FECACA',
                  color: '#991B1B',
                  fontSize: '0.8rem',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px'
                }}
              >
                <AlertCircle size={15} style={{ flexShrink: 0 }} />
                <span>{headerImageError}</span>
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '10px', paddingTop: '4px' }}>
              <button
                type="button"
                disabled={savingHeaderImage}
                onClick={() => setHeaderImageTarget(null)}
                className="crm-btn-secondary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingHeaderImage}
                onClick={handleSaveHeaderImage}
                className="crm-btn-primary"
              >
                {savingHeaderImage ? (
                  <>
                    <span className="crm-spinner-sm" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <span>Save Header Image</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Template Confirmation Modal */}
      {deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-template-modal-title"
          onClick={() => {
            if (!deletingCardId) {
              setDeleteTarget(null);
              setDeleteModalError(null);
            }
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1200,
            background: 'rgba(15, 23, 42, 0.45)',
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
            style={{
              width: '100%',
              maxWidth: '460px',
              background: '#FFFFFF',
              borderRadius: '20px',
              border: '1px solid #E7ECF3',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.12), 0 8px 10px -6px rgba(0, 0, 0, 0.04)',
              padding: '24px',
              display: 'flex',
              flexDirection: 'column',
              gap: '16px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div
                  style={{
                    width: '40px',
                    height: '40px',
                    borderRadius: '12px',
                    background: '#FEE2E2',
                    color: '#DC2626',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0
                  }}
                >
                  <Trash2 size={20} />
                </div>
                <div>
                  <h4
                    id="delete-template-modal-title"
                    style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#1E293B' }}
                  >
                    Delete WhatsApp Template
                  </h4>
                  <p style={{ margin: '2px 0 0 0', fontSize: '0.82rem', color: '#64748B' }}>
                    {deleteTarget.name} • {deleteTarget.language.toUpperCase()}
                  </p>
                </div>
              </div>

              <button
                type="button"
                disabled={Boolean(deletingCardId)}
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteModalError(null);
                }}
                className="crm-row-action-btn"
                aria-label="Close delete dialog"
              >
                <X size={15} />
              </button>
            </div>

            <p style={{ margin: 0, fontSize: '0.9rem', lineHeight: 1.5, color: '#334155' }}>
              {deleteTarget.metaTemplateId || deleteTarget.status !== 'DRAFT' ? (
                <>
                  This will permanently delete <strong>{deleteTarget.name}</strong> from{' '}
                  <strong>Meta WhatsApp Cloud API</strong> and your <strong>BUSINZ HRMS</strong> database.
                  Note that Meta does not allow reusing the same template name for up to 30 days.
                </>
              ) : (
                <>
                  This will permanently delete the local draft template{' '}
                  <strong>{deleteTarget.name}</strong> from BUSINZ HRMS.
                </>
              )}
            </p>

            {deleteModalError && (
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: '12px',
                  background: '#FEF2F2',
                  border: '1px solid #FECACA',
                  color: '#991B1B',
                  fontSize: '0.82rem',
                  lineHeight: 1.45,
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '8px'
                }}
              >
                <AlertCircle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                <div>
                  <div>{deleteModalError.message}</div>
                  {deleteModalError.canForceLocalDelete && (
                    <div style={{ marginTop: '6px', color: '#7F1D1D', fontSize: '0.78rem' }}>
                      You can permanently remove this template from HRMS below — it will stay hidden even if you click Sync Meta later.
                    </div>
                  )}
                </div>
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '10px', flexWrap: 'wrap', paddingTop: '4px' }}>
              <button
                type="button"
                disabled={Boolean(deletingCardId)}
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteModalError(null);
                }}
                className="crm-btn-secondary"
              >
                Cancel
              </button>

              {deleteModalError?.canForceLocalDelete && (
                <button
                  type="button"
                  disabled={Boolean(deletingCardId)}
                  onClick={() => handleConfirmDelete(true)}
                  style={{
                    padding: '8px 14px',
                    borderRadius: '12px',
                    border: '1px solid #FCA5A5',
                    background: '#FEF2F2',
                    color: '#B91C1C',
                    fontSize: '0.84rem',
                    fontWeight: 600,
                    cursor: deletingCardId ? 'not-allowed' : 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                >
                  {deletingCardId ? 'Removing...' : 'Remove from HRMS Only'}
                </button>
              )}

              <button
                type="button"
                disabled={Boolean(deletingCardId)}
                onClick={() => handleConfirmDelete(false)}
                style={{
                  padding: '8px 16px',
                  borderRadius: '12px',
                  border: 'none',
                  background: '#DC2626',
                  color: '#FFFFFF',
                  fontSize: '0.84rem',
                  fontWeight: 600,
                  cursor: deletingCardId ? 'not-allowed' : 'pointer',
                  opacity: deletingCardId ? 0.75 : 1,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                {deletingCardId ? (
                  <>
                    <span className="crm-spinner-sm" />
                    <span>Deleting...</span>
                  </>
                ) : (
                  <>
                    <Trash2 size={14} />
                    <span>{deleteModalError ? 'Retry Delete' : 'Delete Template'}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
