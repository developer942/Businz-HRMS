import React, { useState, useEffect } from 'react';
import {
  Download,
  Eye,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Loader2,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
  Film,
  Volume2
} from 'lucide-react';
import { crmService, type ResolvedCrmMedia } from '../../../services/crmService';

export interface LightboxImagePayload {
  src: string;
  mediaRef: string;
  filename: string;
  caption?: string;
  senderLabel?: string;
  timestampLabel?: string;
}

interface WhatsAppImageAttachmentProps {
  mediaUrl: string;
  caption?: string;
  filename?: string;
  senderLabel?: string;
  timestampLabel?: string;
  isTemplateHeader?: boolean;
  onOpenLightbox: (payload: LightboxImagePayload) => void;
}

export const WhatsAppImageAttachment: React.FC<WhatsAppImageAttachmentProps> = ({
  mediaUrl,
  caption,
  filename,
  senderLabel,
  timestampLabel,
  isTemplateHeader = false,
  onOpenLightbox,
}) => {
  const [resolved, setResolved] = useState<ResolvedCrmMedia | null>(() =>
    !crmService.isMetaMediaId(mediaUrl)
      ? {
          objectUrl: mediaUrl,
          mimeType: '',
          filename: filename || 'whatsapp-image.jpg',
          isObjectUrl: false,
        }
      : null
  );
  const [loading, setLoading] = useState<boolean>(() => crmService.isMetaMediaId(mediaUrl));
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    if (!mediaUrl) {
      setResolved(null);
      setLoading(false);
      return;
    }

    if (!crmService.isMetaMediaId(mediaUrl)) {
      setResolved({
        objectUrl: mediaUrl,
        mimeType: '',
        filename: filename || 'whatsapp-image.jpg',
        isObjectUrl: false,
      });
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    crmService
      .fetchMediaObjectUrl(mediaUrl, { filename, forceRefresh: retryTick > 0 })
      .then((res) => {
        if (cancelled) return;
        setResolved(res);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Unable to load image');
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [mediaUrl, filename, retryTick]);

  const handleOpenView = () => {
    if (!resolved?.objectUrl) return;
    onOpenLightbox({
      src: resolved.objectUrl,
      mediaRef: mediaUrl,
      filename: resolved.filename || filename || 'whatsapp-image.jpg',
      caption,
      senderLabel,
      timestampLabel,
    });
  };

  const handleDownload = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (downloading) return;
    setDownloading(true);
    try {
      await crmService.downloadMedia(mediaUrl, resolved?.filename || filename || 'whatsapp-image.jpg');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setDownloading(false);
    }
  };

  if (loading) {
    return (
      <div className="crm-msg-media-loading" role="status" aria-label="Loading WhatsApp image">
        <Loader2 size={20} className="crm-spin" />
        <span>Loading image...</span>
      </div>
    );
  }

  if (error || !resolved?.objectUrl) {
    return (
      <div className="crm-msg-media-error">
        <div className="crm-msg-media-error-row">
          <ImageIcon size={18} />
          <span>{error || 'Image unavailable'}</span>
        </div>
        <div className="crm-msg-media-error-actions">
          <button
            type="button"
            className="crm-msg-media-pill-btn"
            onClick={() => setRetryTick((t) => t + 1)}
          >
            <RotateCcw size={12} />
            <span>Retry</span>
          </button>
          <button
            type="button"
            className="crm-msg-media-pill-btn primary"
            onClick={handleDownload}
            disabled={downloading}
          >
            <Download size={12} />
            <span>{downloading ? 'Downloading...' : 'Download'}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={isTemplateHeader ? 'crm-msg-template-header-wrap crm-msg-image-interactive' : 'crm-msg-image-wrap crm-msg-image-interactive'}>
      <button
        type="button"
        className="crm-msg-image-trigger"
        onClick={handleOpenView}
        title="Click to view full image"
        aria-label="View full-size WhatsApp image"
      >
        <img
          src={resolved.objectUrl}
          alt={caption || 'WhatsApp Image'}
          className={isTemplateHeader ? 'crm-msg-template-header-img' : 'crm-msg-image-thumb'}
          loading="lazy"
          onError={() => {
            setError('Failed to render image');
          }}
        />
      </button>

      {!isTemplateHeader && (
        <div className="crm-msg-image-actions">
          <button
            type="button"
            className="crm-msg-media-pill-btn"
            onClick={handleOpenView}
            title="View full screen"
            aria-label="View full screen image"
          >
            <Eye size={13} />
            <span>View</span>
          </button>
          <button
            type="button"
            className="crm-msg-media-pill-btn primary"
            onClick={handleDownload}
            disabled={downloading}
            title="Download image"
            aria-label="Download image"
          >
            {downloading ? <Loader2 size={13} className="crm-spin" /> : <Download size={13} />}
            <span>{downloading ? 'Saving...' : 'Download'}</span>
          </button>
        </div>
      )}
    </div>
  );
};

interface WhatsAppDocumentAttachmentProps {
  mediaUrl?: string | null;
  filename: string;
  fileSizeLabel?: string;
}

export const WhatsAppDocumentAttachment: React.FC<WhatsAppDocumentAttachmentProps> = ({
  mediaUrl,
  filename,
  fileSizeLabel,
}) => {
  const [busy, setBusy] = useState<'view' | 'download' | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const handleView = async () => {
    if (!mediaUrl || busy) return;
    setBusy('view');
    setErrMsg(null);
    try {
      const resolved = await crmService.fetchMediaObjectUrl(mediaUrl, { filename });
      window.open(resolved.objectUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to preview document');
    } finally {
      setBusy(null);
    }
  };

  const handleDownload = async () => {
    if (!mediaUrl || busy) return;
    setBusy('download');
    setErrMsg(null);
    try {
      await crmService.downloadMedia(mediaUrl, filename);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="crm-msg-doc-wrap">
      <div className="crm-msg-doc-card">
        <div className="crm-msg-doc-icon-box">
          <FileText size={18} color="#DC2626" />
        </div>
        <div className="crm-msg-doc-meta">
          <div className="crm-msg-doc-name" title={filename}>
            {filename}
          </div>
          <div className="crm-msg-doc-size">
            {fileSizeLabel || 'WhatsApp Document'}
          </div>
        </div>
        {mediaUrl && (
          <div className="crm-msg-doc-actions">
            <button
              type="button"
              className="crm-msg-doc-download-btn"
              title="View document"
              aria-label="View document"
              disabled={busy !== null}
              onClick={handleView}
            >
              {busy === 'view' ? <Loader2 size={14} className="crm-spin" /> : <Eye size={14} />}
            </button>
            <button
              type="button"
              className="crm-msg-doc-download-btn"
              title="Download document"
              aria-label="Download document"
              disabled={busy !== null}
              onClick={handleDownload}
            >
              {busy === 'download' ? <Loader2 size={14} className="crm-spin" /> : <Download size={14} />}
            </button>
          </div>
        )}
      </div>
      {errMsg && <div className="crm-msg-media-inline-err">{errMsg}</div>}
    </div>
  );
};

interface WhatsAppAudioVideoAttachmentProps {
  type: 'audio' | 'video';
  mediaUrl: string;
  filename?: string;
}

export const WhatsAppAudioVideoAttachment: React.FC<WhatsAppAudioVideoAttachmentProps> = ({
  type,
  mediaUrl,
  filename,
}) => {
  const [resolved, setResolved] = useState<ResolvedCrmMedia | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    crmService
      .fetchMediaObjectUrl(mediaUrl, { filename })
      .then((res) => {
        if (cancelled) return;
        setResolved(res);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : `Unable to load ${type}`);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mediaUrl, filename, type]);

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      await crmService.downloadMedia(mediaUrl, resolved?.filename || filename);
    } finally {
      setDownloading(false);
    }
  };

  if (loading) {
    return (
      <div className="crm-msg-media-loading">
        <Loader2 size={16} className="crm-spin" />
        <span>Loading {type}...</span>
      </div>
    );
  }

  if (error || !resolved?.objectUrl) {
    return (
      <div className="crm-msg-media-error">
        <div className="crm-msg-media-error-row">
          {type === 'video' ? <Film size={16} /> : <Volume2 size={16} />}
          <span>{error || `${type} unavailable`}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="crm-msg-av-wrap">
      {type === 'video' ? (
        <video
          src={resolved.objectUrl}
          controls
          playsInline
          className="crm-msg-video-player"
        />
      ) : (
        <audio src={resolved.objectUrl} controls className="crm-msg-audio-player" />
      )}
      <div className="crm-msg-image-actions">
        <button
          type="button"
          className="crm-msg-media-pill-btn primary"
          onClick={handleDownload}
          disabled={downloading}
        >
          {downloading ? <Loader2 size={13} className="crm-spin" /> : <Download size={13} />}
          <span>{downloading ? 'Saving...' : 'Download'}</span>
        </button>
      </div>
    </div>
  );
};

interface WhatsAppMediaLightboxProps {
  image: LightboxImagePayload | null;
  onClose: () => void;
}

export const WhatsAppMediaLightbox: React.FC<WhatsAppMediaLightboxProps> = ({ image, onClose }) => {
  const [zoom, setZoom] = useState(1);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    setZoom(1);
  }, [image?.src]);

  useEffect(() => {
    if (!image) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === '+' || e.key === '=') setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))));
      if (e.key === '-') setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [image, onClose]);

  if (!image) return null;

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      await crmService.downloadMedia(image.mediaRef, image.filename);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      className="crm-lightbox-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="WhatsApp Image Viewer"
      onClick={onClose}
    >
      <div className="crm-lightbox-topbar" onClick={(e) => e.stopPropagation()}>
        <div className="crm-lightbox-meta">
          <div className="crm-lightbox-title">{image.senderLabel || 'WhatsApp Media'}</div>
          {image.timestampLabel && (
            <div className="crm-lightbox-subtitle">{image.timestampLabel}</div>
          )}
        </div>
        <div className="crm-lightbox-controls">
          <button
            type="button"
            className="crm-lightbox-icon-btn"
            onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
            title="Zoom out"
            aria-label="Zoom out"
          >
            <ZoomOut size={16} />
          </button>
          <button
            type="button"
            className="crm-lightbox-zoom-badge"
            onClick={() => setZoom(1)}
            title="Reset zoom"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            className="crm-lightbox-icon-btn"
            onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
            title="Zoom in"
            aria-label="Zoom in"
          >
            <ZoomIn size={16} />
          </button>
          <button
            type="button"
            className="crm-lightbox-icon-btn"
            onClick={() => window.open(image.src, '_blank', 'noopener,noreferrer')}
            title="Open in new tab"
            aria-label="Open image in new tab"
          >
            <ExternalLink size={16} />
          </button>
          <button
            type="button"
            className="crm-lightbox-download-btn"
            onClick={handleDownload}
            disabled={downloading}
          >
            {downloading ? <Loader2 size={15} className="crm-spin" /> : <Download size={15} />}
            <span>{downloading ? 'Downloading...' : 'Download'}</span>
          </button>
          <button
            type="button"
            className="crm-lightbox-icon-btn close"
            onClick={onClose}
            title="Close viewer (Esc)"
            aria-label="Close viewer"
          >
            <X size={18} />
          </button>
        </div>
      </div>

      <div className="crm-lightbox-stage" onClick={(e) => e.stopPropagation()}>
        <img
          src={image.src}
          alt={image.caption || image.filename}
          className="crm-lightbox-img"
          style={{ transform: `scale(${zoom})` }}
        />
      </div>

      {image.caption && (
        <div className="crm-lightbox-caption" onClick={(e) => e.stopPropagation()}>
          {image.caption}
        </div>
      )}
    </div>
  );
};
