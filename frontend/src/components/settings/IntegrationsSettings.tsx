import React, { useState, useEffect } from 'react';
import { useHRMS } from '../../context/HRMSContext';
import { 
  Send, 
  Bot, 
  Mail, 
  Video, 
  CreditCard, 
  Calculator, 
  Fingerprint, 
  Share2, 
  CheckCircle2, 
  XCircle, 
  AlertTriangle, 
  RefreshCw, 
  Settings2, 
  ExternalLink, 
  Eye, 
  EyeOff, 
  Save, 
  X, 
  Check,
  Key,
  MapPin
} from 'lucide-react';
import { API_BASE_URL } from '../../config/api';
import { authService } from '../../services/authService';
import { customerService } from '../../services/customerService';
import { validateIntegrationField, getIntegrationErrors } from '../../utils/integrationValidators';
import {
  getStoredGeminiApiKey,
  setStoredGeminiApiKey,
  getStoredGeminiModel,
  setStoredGeminiModel,
  getStoredGeminiOcrModel,
  setStoredGeminiOcrModel,
  listGeminiModels,
  cleanApiKey,
  syncApiKeyToBackend,
  checkAiServerStatus,
  GeminiModelInfo,
  DEFAULT_GEMINI_OCR_MODEL
} from '../../services/geminiApiService';
import { getStoredGoogleMapsApiKey, setStoredGoogleMapsApiKey } from '../../services/googleMapsLoader';
import { BiometricSyncPanel } from './BiometricSyncPanel';
import { isModuleEntitledForUser } from '../../utils/roleAccess';

// Types for the 8 Enterprise Integrations
export type IntegrationCategory = 'all' | 'communication' | 'recruitment' | 'ai_productivity' | 'finance_erp' | 'hardware';

export interface IntegrationDefinition {
  id: string;
  name: string;
  category: IntegrationCategory;
  categoryLabel: string;
  icon: React.ElementType;
  brandColor: string;
  brandBg: string;
  tagline: string;
  description: string;
  status: 'connected' | 'disconnected' | 'syncing';
  lastSynced: string;
  features: string[];
  docsUrl: string;
  configFields: {
    key: string;
    label: string;
    type: 'text' | 'password' | 'number' | 'select' | 'textarea' | 'checkbox';
    placeholder?: string;
    options?: { label: string; value: string }[];
    helperText?: string;
    defaultValue: any;
    inputMode?: 'none' | 'text' | 'decimal' | 'numeric' | 'tel' | 'search' | 'email' | 'url';
    pattern?: string;
    required?: boolean;
    numericOnly?: boolean;
  }[];
}

export const IntegrationsSettings: React.FC = () => {
  const { integrationsConfig, updateIntegrationsConfig, currentUser } = useHRMS();

  // Toast Feedback State
  const [toastMessage, setToastMessage] = useState<{ text: string; type: 'success' | 'info' | 'error' } | null>(null);

  // Modal Configuration State
  const isBiometricAdmsEnabled = isModuleEntitledForUser('biometric_adms', currentUser);
  const [activeModalIntegration, setActiveModalIntegration] = useState<IntegrationDefinition | null>(null);
  const [biometricModalTab, setBiometricModalTab] = useState<'adms' | 'device_ip'>(
    isBiometricAdmsEnabled ? 'adms' : 'device_ip'
  );

  useEffect(() => {
    if (!isBiometricAdmsEnabled && biometricModalTab === 'adms') {
      setBiometricModalTab('device_ip');
    }
  }, [isBiometricAdmsEnabled, biometricModalTab]);
  const [showPasswordFields, setShowPasswordFields] = useState<Record<string, boolean>>({});
  const [touchedFields, setTouchedFields] = useState<Record<string, boolean>>({});
  const [isTestingConnection, setIsTestingConnection] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);

  // Gemini State Synchronization
  const [geminiKey, setGeminiKey] = useState<string>(() => {
    return getStoredGeminiApiKey() || '';
  });
  const [geminiModel, setGeminiModel] = useState<string>(getStoredGeminiModel());
  const [geminiOcrModel, setGeminiOcrModel] = useState<string>(getStoredGeminiOcrModel());
  const [availableGeminiModels, setAvailableGeminiModels] = useState<GeminiModelInfo[]>([]);

  // Migrate deprecated models on component mount
  useEffect(() => {
    try {
      const storedModel = localStorage.getItem('VRM_GEMINI_MODEL');
      if (storedModel && (['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-1.5-pro', 'gemini-flash-latest'].includes(storedModel) || storedModel.includes('3.6-flash'))) {
        localStorage.setItem('VRM_GEMINI_MODEL', 'gemini-3.5-flash-lite');
        setGeminiModel('gemini-3.5-flash-lite');
      }
      const savedInts = localStorage.getItem('vrm_enterprise_integrations_v6');
      if (savedInts) {
        const parsed = JSON.parse(savedInts);
        let changed = false;
        if (parsed.gemini_ai) {
          if (parsed.gemini_ai.model && (['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-1.5-pro', 'gemini-flash-latest'].includes(parsed.gemini_ai.model) || parsed.gemini_ai.model.includes('3.6-flash'))) {
            parsed.gemini_ai.model = 'gemini-3.5-flash-lite';
            changed = true;
          }
        }
        if (parsed.google_workspace?.appPassword) {
          parsed.google_workspace.appPassword = '';
          changed = true;
        }
        if (changed) {
          localStorage.setItem('vrm_enterprise_integrations_v6', JSON.stringify(parsed));
          setIntegrationFormValues(prev => ({
            ...prev,
            gemini_ai: {
              ...prev.gemini_ai,
              apiKey: parsed.gemini_ai?.apiKey || '',
              model: parsed.gemini_ai?.model || 'gemini-3.5-flash-lite'
            }
          }));
        }
      }
    } catch (e) {}

    const authedJsonFetch = (url: string) =>
      authService.authFetch(url).then(r => (r.ok ? r.json() : null));

    // 1. Synchronize WhatsApp Meta Cloud API real status from backend
    customerService.getWhatsAppConfig()
      .then(cfg => {
        if (cfg) {
          const isLive = Boolean(cfg.isConfigured);
          setConnectionStatuses(prev => ({ ...prev, whatsapp: isLive ? ('connected' as const) : ('disconnected' as const) }));
          if (cfg.phoneNumberId || cfg.wabaId) {
            setIntegrationFormValues(prev => ({
              ...prev,
              whatsapp: {
                ...prev.whatsapp,
                phoneNumberId: prev.whatsapp?.phoneNumberId || cfg.phoneNumberId || '',
                wabaId: prev.whatsapp?.wabaId || cfg.wabaId || '',
                webhookSecret: prev.whatsapp?.webhookSecret || ''
              }
            }));
          }
        }
      })
      .catch(() => {});

    // 2. Synchronize Google Workspace SMTP persistent connection state from PostgreSQL
    authedJsonFetch(`${API_BASE_URL}/settings/smtp/config`)
      .then(res => {
        if (res?.success && res.data) {
          const isLive = Boolean(res.data.connected ?? res.data.configured);
          const hasPw = Boolean(res.data.hasPassword);
          setConnectionStatuses(prev => {
            const next = { ...prev, google_workspace: isLive ? ('connected' as const) : ('disconnected' as const) };
            try {
              localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(next));
            } catch {}
            return next;
          });
          setIntegrationFormValues(prev => ({
            ...prev,
            google_workspace: {
              ...prev.google_workspace,
              smtpHost: res.data.smtpHost || 'smtp.gmail.com',
              smtpPort: String(res.data.smtpPort || 587),
              senderEmail: res.data.senderEmail || '',
              hasSavedPassword: hasPw,
              verifiedAt: res.data.verifiedAt || null,
              appPassword: hasPw ? (res.data.maskedPassword || '••••••••••••••••') : '',
            }
          }));
        }
      })
      .catch(() => {});

    // 3. Synchronize Meta Ads config from backend
    authedJsonFetch(`${API_BASE_URL}/settings/meta-ads/config`)
      .then(res => {
        if (res?.success && res.data) {
          const isLive = Boolean(res.data.isConfigured);
          setConnectionStatuses(prev => ({ ...prev, meta_ads: isLive ? ('connected' as const) : ('disconnected' as const) }));
          if (res.data.businessId || res.data.adAccountId) {
            setIntegrationFormValues(prev => ({
              ...prev,
              meta_ads: {
                ...prev.meta_ads,
                businessId: res.data.businessId || '',
                adAccountId: res.data.adAccountId || '',
                pixelId: res.data.pixelId || '',
                autoIngestCandidates: res.data.autoIngestCandidates ?? false,
                targetJobPost: res.data.targetJobPost || ''
              }
            }));
          }
        }
      })
      .catch(() => {});

    // 4. Synchronize Biometrics config from backend
    authedJsonFetch(`${API_BASE_URL}/settings/biometrics/config`)
      .then(res => {
        if (res?.success && res.data) {
          const isLive = Boolean(res.data.isConfigured);
          setConnectionStatuses(prev => ({ ...prev, biometrics: isLive ? ('connected' as const) : ('disconnected' as const) }));
          if (res.data.deviceIp) {
            setIntegrationFormValues(prev => ({
              ...prev,
              biometrics: {
                ...prev.biometrics,
                deviceIp: res.data.deviceIp || '',
                devicePort: String(res.data.devicePort || 4370),
                syncIntervalMins: Number(res.data.syncIntervalMins || 15),
                deviceBrand: res.data.deviceBrand || '',
                autoSyncMusterRoll: res.data.autoSyncMusterRoll ?? false
              }
            }));
          }
        }
      })
      .catch(() => {});

    // 5. Synchronize Accounting config from backend
    authedJsonFetch(`${API_BASE_URL}/settings/accounting/config`)
      .then(res => {
        if (res?.success && res.data) {
          const isLive = Boolean(res.data.isConfigured);
          setConnectionStatuses(prev => ({ ...prev, tally_zoho: isLive ? ('connected' as const) : ('disconnected' as const) }));
          if (res.data.serverEndpoint || res.data.companyNameInTally) {
            setIntegrationFormValues(prev => ({
              ...prev,
              tally_zoho: {
                ...prev.tally_zoho,
                accountingProvider: res.data.accountingProvider || 'Tally Prime XML Server',
                serverEndpoint: res.data.serverEndpoint || '',
                companyNameInTally: res.data.companyNameInTally || '',
                autoSyncFrequency: res.data.autoSyncFrequency || 'Monthly on Payroll Close'
              }
            }));
          }
        }
      })
      .catch(() => {});

    // 6. Synchronize Google Gemini AI config & status from backend
    checkAiServerStatus()
      .then(aiStatus => {
        if (aiStatus?.isConfigured) {
          setConnectionStatuses(prev => {
            const next = { ...prev, gemini_ai: 'connected' as const };
            localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(next));
            return next;
          });
          if (aiStatus.maskedApiKey) {
            localStorage.setItem('VRM_GEMINI_MASKED_KEY', aiStatus.maskedApiKey);
          }
          const activeKey = getStoredGeminiApiKey() || aiStatus.maskedApiKey || 'AQ.••••••••••••';
          setGeminiKey(activeKey);
          if (aiStatus.model) setGeminiModel(aiStatus.model);
          if (aiStatus.ocrModel) setGeminiOcrModel(aiStatus.ocrModel);
          setIntegrationFormValues(prev => ({
            ...prev,
            gemini_ai: {
              ...prev.gemini_ai,
              apiKey: activeKey,
              model: aiStatus.model || prev.gemini_ai?.model || 'gemini-3.5-flash-lite',
              ocrModel: aiStatus.ocrModel || prev.gemini_ai?.ocrModel || 'gemini-3.5-flash-lite'
            }
          }));

          // Fetch available models from Google API
          listGeminiModels()
            .then(models => {
              if (models && models.length > 0) {
                setAvailableGeminiModels(models);
              }
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
  }, []);

  // Real Integration Activity Logs (persisted in localStorage)
  const [, setActivityLogs] = useState<Array<{
    service: string;
    color: string;
    event: string;
    detail: string;
    time: string;
    status: string;
  }>>(() => {
    try {
      const saved = localStorage.getItem('vrm_integration_logs_v1');
      if (saved) return JSON.parse(saved);
    } catch (e) {}
    return [];
  });

  // Persistent Integration Form Values
  const [integrationFormValues, setIntegrationFormValues] = useState<Record<string, Record<string, any>>>(() => {
    // Purge deprecated mock data caches & autofilled browser credentials
    try {
      localStorage.removeItem('vrm_enterprise_integrations_v2');
      localStorage.removeItem('vrm_integration_statuses_v2');
      localStorage.removeItem('vrm_enterprise_integrations_v3');
      localStorage.removeItem('vrm_enterprise_integrations_v4');
      localStorage.removeItem('vrm_enterprise_integrations_v5');
    } catch (e) {}

    const saved = localStorage.getItem('vrm_enterprise_integrations_v6');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed.gemini_ai?.apiKey) {
          parsed.gemini_ai.apiKey = '';
          localStorage.setItem('vrm_enterprise_integrations_v6', JSON.stringify(parsed));
        }
        if (parsed.meta_ads) {
          if (parsed.meta_ads.adAccountId && parsed.meta_ads.adAccountId.includes('@')) {
            parsed.meta_ads.adAccountId = '';
            parsed.meta_ads.pageAccessToken = '';
          }
        }
        if (parsed.google_workspace) {
          if (!parsed.google_workspace.smtpHost) {
            parsed.google_workspace.smtpHost = 'smtp.gmail.com';
          }
          if (!parsed.google_workspace.smtpPort) {
            parsed.google_workspace.smtpPort = '587';
          }
          // Never keep plaintext SMTP App Password in browser localStorage
          if (parsed.google_workspace.appPassword && !String(parsed.google_workspace.appPassword).includes('•')) {
            parsed.google_workspace.appPassword = '';
            localStorage.setItem('vrm_enterprise_integrations_v6', JSON.stringify(parsed));
          }
        }
        if (parsed.biometrics) {
          if (parsed.biometrics.devicePort === 4370 || parsed.biometrics.devicePort === '4370' || !parsed.biometrics.deviceIp) {
            parsed.biometrics.devicePort = '';
          }
        }
        return parsed;
      } catch (e) {
        console.error('Failed to parse saved integrations', e);
      }
    }
    return {
      whatsapp: {
        phoneNumberId: '',
        wabaId: '',
        accessToken: '',
        webhookSecret: '',
        autoSendPayslip: false,
        autoSendLeaveAlert: false
      },
      meta_ads: {
        businessId: '',
        adAccountId: '',
        pageAccessToken: '',
        pixelId: '',
        autoIngestCandidates: false,
        targetJobPost: ''
      },
      gemini_ai: {
        apiKey: getStoredGeminiApiKey() || '',
        model: getStoredGeminiModel(),
        ocrModel: getStoredGeminiOcrModel(),
        enableTanglishTamil: true,
        temperature: 0.7
      },
      google_workspace: {
        smtpHost: 'smtp.gmail.com',
        smtpPort: '587',
        senderEmail: '',
        appPassword: '',
        syncGoogleCalendar: false
      },
      tally_zoho: {
        accountingProvider: 'Tally Prime XML Server',
        serverEndpoint: '',
        companyNameInTally: '',
        autoSyncFrequency: 'Monthly on Payroll Close',
        authToken: ''
      },
      biometrics: {
        deviceIp: '',
        devicePort: '',
        syncIntervalMins: 15,
        deviceBrand: '',
        autoSyncMusterRoll: false
      }
    };
  });

  // Dynamic Connection Status Mapping
  const [connectionStatuses, setConnectionStatuses] = useState<Record<string, 'connected' | 'disconnected' | 'syncing'>>(() => {
    const saved = localStorage.getItem('vrm_integration_statuses_v3');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (!getStoredGeminiApiKey()) {
          parsed.gemini_ai = 'disconnected';
        }
        return parsed;
      } catch (e) {
        console.error('Failed to parse statuses', e);
      }
    }
    return {
      whatsapp: 'disconnected',
      meta_ads: 'disconnected',
      gemini_ai: getStoredGeminiApiKey() ? 'connected' : 'disconnected',
      google_workspace: 'disconnected',
      tally_zoho: 'disconnected',
      biometrics: 'disconnected',
      google_maps: getStoredGoogleMapsApiKey() ? 'connected' : 'disconnected'
    };
  });

  const triggerToast = (text: string, type: 'success' | 'info' | 'error' = 'success') => {
    setToastMessage({ text, type });
    setTimeout(() => setToastMessage(null), 3500);
  };

  // Unified field validation using shared integration validator
  const validateField = (integrationId: string, key: string, val: any): string => {
    const currentVals = integrationFormValues[integrationId] || {};
    return validateIntegrationField(integrationId, key, val, currentVals);
  };

  const getFormErrors = (integrationId: string, vals?: Record<string, any>): Record<string, string> => {
    const def = getIntegrationById(integrationId);
    if (!def) return {};
    const values = vals || integrationFormValues[integrationId] || {};
    return getIntegrationErrors(integrationId, def.configFields, values);
  };

  // Helper to dynamically verify whether an integration is verified and connected
  const computeIntegrationConnected = (integrationId: string, _vals?: Record<string, any>): boolean => {
    return connectionStatuses[integrationId] === 'connected';
  };

  const persistFormValuesWithoutSecrets = (values: Record<string, Record<string, any>>) => {
    try {
      const sanitized: Record<string, Record<string, any>> = { ...values };
      if (sanitized.google_workspace) {
        sanitized.google_workspace = {
          ...sanitized.google_workspace,
          appPassword: '',
        };
      }
      if (sanitized.gemini_ai) {
        sanitized.gemini_ai = {
          ...sanitized.gemini_ai,
          apiKey: '',
        };
      }
      localStorage.setItem('vrm_enterprise_integrations_v6', JSON.stringify(sanitized));
    } catch {}
  };

  const handleDisconnectGoogleWorkspace = async () => {
    const confirmed = window.confirm(
      'Disconnect Google Workspace / Gmail SMTP? Outgoing emails will pause until you reconnect.'
    );
    if (!confirmed) return;

    try {
      const res = await authService.authFetch(`${API_BASE_URL}/settings/smtp/disconnect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) {
        throw new Error(data.error?.message || data.message || 'Failed to disconnect Google Workspace SMTP.');
      }

      setConnectionStatuses(prev => {
        const next = { ...prev, google_workspace: 'disconnected' as const };
        try {
          localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(next));
        } catch {}
        return next;
      });
      recordAuditLog(
        'Google Workspace / Gmail SMTP',
        '#EA4335',
        'Disconnected by Admin',
        'SMTP relay explicitly disconnected in PostgreSQL. Click Connect or Test Connection to reconnect.',
        'Disconnected'
      );
      setTestResult({
        success: false,
        message: 'Google Workspace / Gmail SMTP disconnected. Click Test Connection or Save Configuration to reconnect.',
      });
      triggerToast('Google Workspace / Gmail SMTP disconnected', 'info');
    } catch (err: any) {
      triggerToast(err.message || 'Failed to disconnect Google Workspace SMTP', 'error');
    }
  };

  const handleToggleConnection = async (integrationId: string) => {
    const current = connectionStatuses[integrationId];
    const newStatus: 'connected' | 'disconnected' = current === 'connected' ? 'disconnected' : 'connected';

    // Google Workspace SMTP connection state is durably persisted in PostgreSQL
    if (integrationId === 'google_workspace') {
      if (newStatus === 'disconnected') {
        await handleDisconnectGoogleWorkspace();
        return;
      }
      const gVals = integrationFormValues.google_workspace || {};
      if (gVals.hasSavedPassword && gVals.senderEmail) {
        try {
          const res = await authService.authFetch(`${API_BASE_URL}/settings/smtp/test-connection`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              smtpHost: String(gVals.smtpHost || 'smtp.gmail.com').trim(),
              smtpPort: Number(gVals.smtpPort) || 587,
              senderEmail: String(gVals.senderEmail || '').trim(),
              appPassword: '',
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || data.success === false) {
            throw new Error(data.error?.message || data.message || 'Could not reconnect SMTP');
          }
          setConnectionStatuses(prev => {
            const next = { ...prev, google_workspace: 'connected' as const };
            try {
              localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(next));
            } catch {}
            return next;
          });
          triggerToast('Google Workspace / Gmail SMTP reconnected permanently', 'success');
          return;
        } catch (err: any) {
          const item = getIntegrationById('google_workspace');
          if (item) {
            handleOpenConfig(item);
            triggerToast(err.message || 'Please verify your Google Workspace SMTP credentials to connect', 'info');
          }
          return;
        }
      }
      const item = getIntegrationById('google_workspace');
      if (item) {
        handleOpenConfig(item);
        triggerToast(`Please enter your ${item.name} credentials to connect`, 'info');
      }
      return;
    }

    if (newStatus === 'connected') {
      const vals = integrationFormValues[integrationId] || {};
      const hasCreds = computeIntegrationConnected(integrationId, vals);
      if (!hasCreds) {
        const item = getIntegrationById(integrationId);
        if (item) {
          handleOpenConfig(item);
          triggerToast(`Please enter your ${item.name} credentials to connect`, 'info');
          return;
        }
      }
    } else {
      if (integrationId === 'gemini_ai') {
        setStoredGeminiApiKey('');
        setGeminiKey('');
        syncApiKeyToBackend('', 'gemini-2.0-flash');
      }
    }

    const updatedStatuses = {
      ...connectionStatuses,
      [integrationId]: newStatus
    };
    setConnectionStatuses(updatedStatuses);
    localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(updatedStatuses));

    const item = getIntegrationById(integrationId);
    if (newStatus === 'connected') {
      triggerToast(`${item?.name || integrationId} connected successfully`, 'success');
    } else {
      triggerToast(`${item?.name || integrationId} disconnected`, 'info');
    }
  };

  // 8 Complete Enterprise Integrations Definitions
  const INTEGRATIONS: IntegrationDefinition[] = [
    {
      id: 'whatsapp',
      name: 'WhatsApp Business Cloud API (Meta)',
      category: 'communication',
      categoryLabel: 'Communication',
      icon: Send,
      brandColor: '#25D366',
      brandBg: '#DCFCE7',
      tagline: 'Automated Payslips, Attendance Punch & Leave Approvals',
      description: 'Send high-priority template messages, monthly salary slip PDFs, and instant OTP punch verification directly to employee WhatsApp numbers.',
      status: connectionStatuses['whatsapp'] || 'disconnected',
      lastSynced: connectionStatuses['whatsapp'] === 'connected' ? 'Active' : 'Not configured',
      features: [
        'Automated Salary Slip PDF dispatch',
        'Daily Punch In / Out confirmation alerts',
        'Manager Leave Approval interactive buttons',
        'Company holiday and emergency broadcast notices'
      ],
      docsUrl: 'https://developers.facebook.com/docs/whatsapp/cloud-api',
      configFields: [
        {
          key: 'phoneNumberId',
          label: 'WhatsApp Phone Number ID',
          type: 'text',
          inputMode: 'numeric',
          pattern: '[0-9]*',
          required: true,
          numericOnly: true,
          placeholder: 'e.g. 109823485729104',
          helperText: 'Found in Meta Business Suite > WhatsApp App Settings (Digits 0–9 only)',
          defaultValue: ''
        },
        {
          key: 'wabaId',
          label: 'WhatsApp Business Account ID (WABA ID)',
          type: 'text',
          inputMode: 'numeric',
          pattern: '[0-9]*',
          required: true,
          numericOnly: true,
          placeholder: 'e.g. 782910485729102',
          helperText: 'Found in Meta Business Suite > WhatsApp Accounts (Digits 0–9 only)',
          defaultValue: ''
        },
        {
          key: 'accessToken',
          label: 'Permanent System User Access Token',
          type: 'password',
          required: true,
          placeholder: 'EAAG9ZCK1k3k8BO...',
          helperText: 'Permanent token with whatsapp_business_messaging permissions',
          defaultValue: ''
        },
        {
          key: 'webhookSecret',
          label: 'Webhook Verification Token',
          type: 'text',
          required: true,
          placeholder: 'e.g. businz_wa_sec_2026',
          helperText: 'Secret token used to authenticate incoming Meta webhook notifications',
          defaultValue: ''
        }
      ]
    },
    {
      id: 'meta_ads',
      name: 'Meta Ads (Facebook & Instagram Lead Sync)',
      category: 'recruitment',
      categoryLabel: 'Recruitment & Ads',
      icon: Share2,
      brandColor: '#0081FB',
      brandBg: '#EFF6FF',
      tagline: 'Instant Candidate Lead Ingestion into Recruitment Pipeline',
      description: 'Real-time synchronization of candidate job applicants generated from Meta Instant Form Lead Ads directly into Businz HRM Candidate Screening.',
      status: connectionStatuses['meta_ads'] || 'disconnected',
      lastSynced: connectionStatuses['meta_ads'] === 'connected' ? 'Active' : 'Not configured',
      features: [
        'Instant Candidate Lead capture from Facebook & Instagram',
        'Auto-mapping candidate Phone, Experience, and Resume Link',
        'Automated Stage Tagging: "Meta Ads Applicant"',
        'Meta Pixel conversion tracking for hired employees'
      ],
      docsUrl: 'https://developers.facebook.com/docs/marketing-apis',
      configFields: [
        {
          key: 'businessId',
          label: 'Meta Business Manager ID',
          type: 'text',
          inputMode: 'numeric',
          pattern: '[0-9]*',
          required: true,
          numericOnly: true,
          placeholder: 'e.g. 482910492817291',
          helperText: 'Found in Meta Business Suite > Business Settings (Digits 0–9 only)',
          defaultValue: ''
        },
        {
          key: 'adAccountId',
          label: 'Meta Ad Account ID',
          type: 'text',
          inputMode: 'numeric',
          required: true,
          placeholder: 'e.g. 982710491029 or act_982710491029',
          helperText: 'Numeric identifier, e.g. 982710491029 or act_982710491029 (Digits only)',
          defaultValue: ''
        },
        {
          key: 'pageAccessToken',
          label: 'Facebook Page Access Token',
          type: 'password',
          required: true,
          placeholder: 'EAAB9ZBK81L29kP...',
          helperText: 'Required to read candidate leadgen webhook payloads in real time',
          defaultValue: ''
        },
        {
          key: 'pixelId',
          label: 'Meta Conversion Pixel ID',
          type: 'text',
          inputMode: 'numeric',
          pattern: '[0-9]*',
          numericOnly: true,
          placeholder: 'e.g. 829104859102948',
          helperText: 'Optional: Numeric Pixel ID for conversion tracking (Digits only)',
          defaultValue: ''
        }
      ]
    },
    {
      id: 'gemini_ai',
      name: 'Google Gemini AI & BUSINZ Chat Bot',
      category: 'ai_productivity',
      categoryLabel: 'AI & Productivity',
      icon: Bot,
      brandColor: '#0E7490',
      brandBg: '#ECFEFF',
      tagline: 'Multi-lingual Generative HRM Policy & Query Intelligence',
      description: 'Supercharge HRM with Google Gemini models powering BUSINZ Chat Bot to answer employee policy questions in Tamil, English, and Tanglish.',
      status: connectionStatuses['gemini_ai'] === 'connected' || Boolean(geminiKey) ? 'connected' : 'disconnected',
      lastSynced: connectionStatuses['gemini_ai'] === 'connected' || Boolean(geminiKey) ? 'Connected & Verified (PostgreSQL)' : 'API Key Required',
      features: [
        'Natural Language HR Policy & Leave Balance answers',
        'Tamil, Tanglish, Hindi, and English multilingual AI responses',
        'Automated Monthly Performance & Muster Roll analytical summaries',
        'Direct connection to official Google AI Studio API'
      ],
      docsUrl: 'https://aistudio.google.com/app/apikey',
      configFields: [
        {
          key: 'apiKey',
          label: 'Google Gemini AI Studio API Key',
          type: 'password',
          required: !(connectionStatuses['gemini_ai'] === 'connected' || Boolean(geminiKey)),
          placeholder: (connectionStatuses['gemini_ai'] === 'connected' || Boolean(geminiKey))
            ? '•••••••••••••••• (API Key Active in PostgreSQL - enter new key to replace)'
            : 'AIzaSy... or AQ....',
          helperText: 'Get your free API key at aistudio.google.com/app/apikey (starts with AQ... or AIzaSy...)',
          defaultValue: geminiKey || ''
        },
        {
          key: 'model',
          label: 'Active Gemini AI Model (BUSINZ Chat Bot)',
          type: 'select',
          options: availableGeminiModels.length
            ? availableGeminiModels.map(model => ({ label: model.displayName, value: model.name }))
            : [
                { label: 'Gemini 3.5 Flash Lite (Fast & Recommended)', value: 'gemini-3.5-flash-lite' },
                { label: 'Gemini 3.8 Flash', value: 'gemini-3.8-flash' }
              ],
          defaultValue: (geminiModel && !['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-1.5-pro'].includes(geminiModel)) ? geminiModel : 'gemini-3.5-flash-lite'
        },
        {
          key: 'ocrModel',
          label: 'Visiting Card Scanner OCR Model (Vision Multimodal)',
          type: 'select',
          options: (() => {
            const toOpt = (model: GeminiModelInfo) => ({ label: model.displayName, value: model.name });
            const visionModels = availableGeminiModels.filter(model => model.isVisionCapable !== false);
            // Never leave the OCR dropdown empty: fall back to every Gemini model, then to built-in defaults
            const source = visionModels.length ? visionModels : availableGeminiModels.filter(m => /gemini/i.test(m.name));
            const opts = source.length ? source.map(toOpt) : [
              { label: 'Gemini 3.5 Flash Lite (Fast & Recommended)', value: 'gemini-3.5-flash-lite' },
              { label: 'Gemini 3.8 Flash', value: 'gemini-3.8-flash' }
            ];
            const current = geminiOcrModel || getStoredGeminiOcrModel();
            if (current && !opts.some(o => o.value === current)) opts.unshift({ label: current, value: current });
            return opts;
          })(),
          helperText: 'Independent multimodal vision model used for visiting card extraction. Separate from BUSINZ Chat Bot model.',
          defaultValue: (geminiOcrModel && !['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-1.5-pro'].includes(geminiOcrModel)) ? geminiOcrModel : 'gemini-3.5-flash-lite'
        }
      ]
    },
    {
      id: 'google_workspace',
      name: 'Google Workspace / Gmail SMTP & Calendar',
      category: 'communication',
      categoryLabel: 'Communication',
      icon: Mail,
      brandColor: '#EA4335',
      brandBg: '#FEE2E2',
      tagline: 'Corporate Email Relays & Google Calendar Interview Sync',
      description: 'Send professional company emails (Offer Letters, Payslip notifications, Leave approvals) and synchronize candidate interview slots onto Google Calendar.',
      status: connectionStatuses['google_workspace'] || 'disconnected',
      lastSynced: connectionStatuses['google_workspace'] === 'connected' ? 'Connected & Verified (PostgreSQL)' : 'Not configured',
      features: [
        'High-deliverability Gmail SMTP relay server',
        'Automatic Google Calendar invite generation for interviews',
        'Official branding with DKIM & SPF authenticated domain',
        'Automated resignation and onboarding document delivery'
      ],
      docsUrl: 'https://support.google.com/mail/answer/185833',
      configFields: [
        {
          key: 'smtpHost',
          label: 'SMTP Relay Server Host',
          type: 'text',
          required: true,
          placeholder: 'e.g. smtp.gmail.com',
          helperText: 'Hostname only (e.g. smtp.gmail.com). URL schemes like https:// are rejected.',
          defaultValue: 'smtp.gmail.com'
        },
        {
          key: 'smtpPort',
          label: 'SMTP Port',
          type: 'text',
          inputMode: 'numeric',
          pattern: '[0-9]*',
          numericOnly: true,
          required: true,
          placeholder: 'e.g. 587',
          helperText: 'Port 587 (STARTTLS) or 465 (SSL/TLS). Integers 1–65535 only.',
          defaultValue: '587'
        },
        {
          key: 'senderEmail',
          label: 'Corporate Sender Email Address',
          type: 'text',
          inputMode: 'email',
          required: true,
          placeholder: 'e.g. hr@yourcompany.com',
          helperText: 'Official company email for offer letters and payslip notices.',
          defaultValue: ''
        },
        {
          key: 'appPassword',
          label: 'Google Account App Password (16-digits)',
          type: 'password',
          required: !Boolean(integrationFormValues['google_workspace']?.hasSavedPassword),
          placeholder: integrationFormValues['google_workspace']?.hasSavedPassword
            ? '•••••••••••••••• (Saved in PostgreSQL — enter new password to replace)'
            : 'Enter 16-digit Google App Password',
          helperText: 'Generate from myaccount.google.com > Security > 2-Step Verification > App Passwords. Formatting spaces are removed automatically.',
          defaultValue: ''
        },
        {
          key: 'testRecipientEmail',
          label: 'Send Test Email To (Optional)',
          type: 'text',
          inputMode: 'email',
          placeholder: 'e.g. developer@businz.com',
          helperText: 'Optional: Enter an email address to receive a live test email upon successful verification.',
          defaultValue: ''
        }
      ]
    },
    {
      id: 'tally_zoho',
      name: 'Tally Prime & Zoho Books Accounting Sync',
      category: 'finance_erp',
      categoryLabel: 'Finance & ERP',
      icon: Calculator,
      brandColor: '#F59E0B',
      brandBg: '#FEF3C7',
      tagline: 'Automated Payroll Journal Entries & Cost Center Ledgers',
      description: 'Bi-directional XML sync and REST API mapping between Businz HRM payroll calculation output and Tally Prime / Zoho Books corporate accounting ledgers.',
      status: connectionStatuses['tally_zoho'] || 'disconnected',
      lastSynced: connectionStatuses['tally_zoho'] === 'connected' ? 'Active' : 'Not configured',
      features: [
        'Automated Salary Expense & PF/ESIC Liability Journal Vouchers',
        'Department-wise Employee Cost Center allocation',
        'Tally Prime XML Server push & Zoho Books OAuth sync',
        'Advance Loan recovery ledger balance synchronization'
      ],
      docsUrl: 'https://tallysolutions.com/tally/tally-prime-xml-integration',
      configFields: [
        {
          key: 'accountingProvider',
          label: 'Accounting Platform',
          type: 'select',
          options: [
            { label: 'Tally Prime (XML Server on Local LAN)', value: 'Tally Prime XML Server' },
            { label: 'Zoho Books (Cloud REST API)', value: 'Zoho Books Cloud API' },
            { label: 'QuickBooks Online (Intuit API)', value: 'QuickBooks Online' }
          ],
          defaultValue: 'Tally Prime XML Server'
        },
        {
          key: 'serverEndpoint',
          label: 'Tally Server IP Address / Port (or Cloud Endpoint)',
          type: 'text',
          placeholder: 'e.g. http://192.168.1.100:9000',
          helperText: 'Structured endpoint with protocol and port (e.g. http://192.168.1.100:9000)',
          defaultValue: ''
        },
        {
          key: 'companyNameInTally',
          label: 'Company Name in Tally / Organization ID',
          type: 'text',
          required: true,
          placeholder: 'e.g. YOUR COMPANY PVT LTD',
          helperText: 'Exact Company Name registered in Tally or Zoho Organization ID.',
          defaultValue: ''
        },
        {
          key: 'autoSyncFrequency',
          label: 'Automatic Sync Trigger',
          type: 'select',
          options: [
            { label: 'Monthly on Payroll Approval (Recommended)', value: 'Monthly on Payroll Close' },
            { label: 'Weekly Ledger Update', value: 'Weekly Ledger Update' },
            { label: 'Manual Sync Only', value: 'Manual' }
          ],
          defaultValue: 'Monthly on Payroll Close'
        }
      ]
    },
    {
      id: 'biometrics',
      name: 'Biometric Attendance Hardware Gateway',
      category: 'hardware',
      categoryLabel: 'Hardware & IoT',
      icon: Fingerprint,
      brandColor: '#0E7490',
      brandBg: '#ECFEFF',
      tagline: 'eSSL & ZKTeco Fingerprint and Face Scanner Synchronization',
      description: 'Connect on-premise or cloud biometric punch terminals to automatically feed real-time employee check-in and check-out logs into the Muster Roll.',
      status: connectionStatuses['biometrics'] || 'disconnected',
      lastSynced: connectionStatuses['biometrics'] === 'connected' ? 'Live Polling' : 'Not configured',
      features: [
        'Direct TCP/IP LAN and ADMS Cloud polling protocols',
        'eSSL, ZKTeco, Mantra, and Realtime hardware compatibility',
        'Auto-punch mapping to Early In, Grace Period, and Late In marks',
        'Automatic offline buffer punch synchronization on network recovery'
      ],
      docsUrl: 'https://zkteco.in/support/sdk-documentation',
      configFields: [
        {
          key: 'deviceIp',
          label: 'Biometric Server / Device IP Address',
          type: 'text',
          required: true,
          placeholder: 'e.g. 192.168.1.201',
          helperText: 'IPv4, IPv6, or DNS hostname of your biometric attendance device/server (no URL schemes)',
          defaultValue: ''
        },
        {
          key: 'devicePort',
          label: 'Device TCP Port',
          type: 'text',
          inputMode: 'numeric',
          pattern: '[0-9]*',
          numericOnly: true,
          required: true,
          placeholder: 'e.g. 4370',
          helperText: 'Device TCP Port (1–65535). Standard port for ZKTeco/eSSL is 4370 (integers only)',
          defaultValue: ''
        },
        {
          key: 'syncIntervalMins',
          label: 'Polling Sync Frequency',
          type: 'select',
          options: [
            { label: 'Every 5 Minutes (Real-Time)', value: '5' },
            { label: 'Every 15 Minutes (Standard)', value: '15' },
            { label: 'Every 30 Minutes', value: '30' },
            { label: 'Every 60 Minutes', value: '60' }
          ],
          defaultValue: String(integrationsConfig.biometricDevice?.syncIntervalMins || 15)
        },
        {
          key: 'deviceBrand',
          label: 'Device Hardware Brand / Firmware',
          type: 'text',
          required: true,
          placeholder: 'e.g. eSSL SilkBio-101TC & ZKTeco iFace',
          helperText: 'Hardware brand and model identifier (letters, numbers, hyphens)',
          defaultValue: ''
        }
      ]
    },
    {
      id: 'google_maps',
      name: 'Google Maps Platform & Live GPS Field Tracking',
      category: 'hardware',
      categoryLabel: 'Hardware & IoT',
      icon: MapPin,
      brandColor: '#4285F4',
      brandBg: '#E8F0FE',
      tagline: 'Snap-to-Roads, Accurate Travel KM & Live Route Playback',
      description: 'Connect Google Maps Platform APIs (Maps JavaScript, Routes, Roads, Geocoding) for high-accuracy road-snapped vehicle and field staff route tracking and distance reimbursement.',
      status: connectionStatuses['google_maps'] || (getStoredGoogleMapsApiKey() ? 'connected' : 'disconnected'),
      lastSynced: getStoredGoogleMapsApiKey() ? 'API Key Active' : 'Not configured',
      features: [
        'Google Maps JavaScript API interactive live map rendering',
        'Google Roads API Snap-to-Roads route alignment',
        'Google Routes / Directions API for missing background gap calculation',
        'Interactive route playback with speed and accuracy telemetry'
      ],
      docsUrl: 'https://developers.google.com/maps/documentation',
      configFields: [
        {
          key: 'apiKey',
          label: 'Google Maps Platform API Key',
          type: 'password',
          required: true,
          placeholder: 'AIzaSy...',
          helperText: 'API key with Maps JavaScript, Routes, and Roads APIs enabled (from console.cloud.google.com)',
          defaultValue: getStoredGoogleMapsApiKey() || ''
        },
        {
          key: 'enableRoadsApi',
          label: 'Enable Google Roads API (Snap to Roads)',
          type: 'checkbox',
          helperText: 'Automatically snap recorded GPS points to actual road centerlines',
          defaultValue: true
        },
        {
          key: 'enableRoutesApi',
          label: 'Enable Google Routes API (Gap Route Estimation)',
          type: 'checkbox',
          helperText: 'Calculate real road route when mobile phone was locked or backgrounded',
          defaultValue: true
        }
      ]
    },
    {
      id: 'sms_otp_gateway',
      name: 'Indian DLT SMS OTP Gateway (Mobile Login)',
      category: 'communication',
      categoryLabel: 'Communication',
      icon: Key,
      brandColor: '#0E7490',
      brandBg: '#ECFEFF',
      tagline: 'TRAI DLT-Compliant Mobile Number OTP Authentication',
      description: 'Configure an authorized Indian DLT-compliant SMS gateway (MSG91, Fast2SMS, Textlocal, Twilio) for employee Mobile OTP sign-in. Mobile OTP remains disabled until verified.',
      status: connectionStatuses['sms_otp_gateway'] || 'disconnected',
      lastSynced: connectionStatuses['sms_otp_gateway'] === 'connected' ? 'DLT Verified' : 'Disabled until configured',
      features: [
        'TRAI DLT Principal Entity ID & Approved OTP Template enforcement',
        'E.164 (+91) verified employee mobile number normalization',
        'AES-256-GCM encrypted API credentials (never exposed to browser)',
        'Automatic protection against unknown or duplicate mobile numbers'
      ],
      docsUrl: 'https://docs.msg91.com/reference/send-otp-message',
      configFields: [
        {
          key: 'provider',
          label: 'Authorized SMS Gateway Provider',
          type: 'select',
          options: [
            { label: 'MSG91 Enterprise DLT Gateway', value: 'MSG91' },
            { label: 'Fast2SMS DLT OTP Route', value: 'Fast2SMS' },
            { label: 'Textlocal India DLT', value: 'Textlocal' },
            { label: 'Twilio Programmable SMS (DLT)', value: 'Twilio' },
            { label: 'Custom HTTPS DLT Gateway', value: 'Custom_DLT' }
          ],
          defaultValue: 'MSG91'
        },
        {
          key: 'apiEndpoint',
          label: 'SMS Gateway HTTPS API Endpoint',
          type: 'text',
          inputMode: 'url',
          required: true,
          placeholder: 'https://control.msg91.com/api/v5/otp',
          helperText: 'Official HTTPS OTP dispatch endpoint of your SMS provider.',
          defaultValue: 'https://control.msg91.com/api/v5/otp'
        },
        {
          key: 'senderId',
          label: 'DLT Approved Sender ID (6-Character Header)',
          type: 'text',
          required: true,
          placeholder: 'e.g. BUSINZ',
          helperText: '3 to 6 alphanumeric characters registered on your DLT portal (e.g. BUSINZ).',
          defaultValue: ''
        },
        {
          key: 'dltEntityId',
          label: 'TRAI DLT Principal Entity ID (PE ID)',
          type: 'text',
          inputMode: 'numeric',
          pattern: '[0-9]*',
          numericOnly: true,
          required: true,
          placeholder: 'e.g. 1201159283746519283',
          helperText: '10 to 25 numeric digits issued by Jio/Airtel/VIL/BSNL DLT portal.',
          defaultValue: ''
        },
        {
          key: 'dltTemplateId',
          label: 'TRAI DLT Approved OTP Template ID',
          type: 'text',
          inputMode: 'numeric',
          pattern: '[0-9]*',
          numericOnly: true,
          required: true,
          placeholder: 'e.g. 1207161829384756102',
          helperText: '10 to 25 numeric digits for your approved OTP SMS template.',
          defaultValue: ''
        },
        {
          key: 'apiKey',
          label: 'SMS Provider API Key / Auth Token',
          type: 'password',
          required: true,
          placeholder: '•••••••••••••••• (Encrypted on Server)',
          helperText: 'Stored encrypted with AES-256-GCM on backend; never returned to the frontend.',
          defaultValue: ''
        },
        {
          key: 'enabled',
          label: 'Enable Mobile OTP Sign-In (Requires Verified DLT Provider)',
          type: 'checkbox',
          helperText: 'Keep disabled until your SMS provider connection and DLT template are tested.',
          defaultValue: false
        }
      ]
    }
  ];

  const getIntegrationById = (id: string) => INTEGRATIONS.find(i => i.id === id);

  // Handle Opening Configuration Modal
  const handleOpenConfig = (item: IntegrationDefinition) => {
    if (item.id === 'gemini_ai') {
      const currentStoredKey = getStoredGeminiApiKey();
      const currentStoredModel = getStoredGeminiModel();
      const currentStoredOcrModel = getStoredGeminiOcrModel() || DEFAULT_GEMINI_OCR_MODEL;
      setIntegrationFormValues(prev => {
        const existingKey = prev.gemini_ai?.apiKey || '';
        const cleanKey = existingKey || currentStoredKey;
        return {
          ...prev,
          gemini_ai: {
            ...prev.gemini_ai,
            apiKey: cleanKey,
            model: prev.gemini_ai?.model || currentStoredModel,
            ocrModel: prev.gemini_ai?.ocrModel || currentStoredOcrModel
          }
        };
      });
      setGeminiKey(currentStoredKey);
      setGeminiModel(currentStoredModel);
      setGeminiOcrModel(currentStoredOcrModel);
    }
    if (item.id === 'google_workspace') {
      setIntegrationFormValues(prev => {
        const gw = prev.google_workspace || {};
        return {
          ...prev,
          google_workspace: {
            ...gw,
            smtpHost: gw.smtpHost || 'smtp.gmail.com',
            smtpPort: gw.smtpPort || '587',
            senderEmail: gw.senderEmail || '',
            appPassword: gw.appPassword || (gw.hasSavedPassword ? '••••••••••••••••' : ''),
          }
        };
      });

      authService.authFetch(`${API_BASE_URL}/settings/smtp/config`)
        .then(r => (r.ok ? r.json() : null))
        .then(res => {
          if (res?.success && res.data) {
            const isLive = Boolean(res.data.connected ?? res.data.configured);
            const hasPw = Boolean(res.data.hasPassword);
            setConnectionStatuses(prev => {
              const next = { ...prev, google_workspace: isLive ? ('connected' as const) : ('disconnected' as const) };
              try {
                localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(next));
              } catch {}
              return next;
            });
            setIntegrationFormValues(prev => ({
              ...prev,
              google_workspace: {
                ...prev.google_workspace,
                smtpHost: res.data.smtpHost || prev.google_workspace?.smtpHost || 'smtp.gmail.com',
                smtpPort: String(res.data.smtpPort || prev.google_workspace?.smtpPort || '587'),
                senderEmail: res.data.senderEmail || prev.google_workspace?.senderEmail || '',
                hasSavedPassword: hasPw,
                verifiedAt: res.data.verifiedAt || null,
                appPassword: hasPw
                  ? (res.data.maskedPassword || '••••••••••••••••')
                  : (prev.google_workspace?.appPassword || ''),
              }
            }));
          }
        })
        .catch(() => {});
    }

    if (item.id === 'meta_ads') {
      const token = sessionStorage.getItem('vrm_auth_token') || localStorage.getItem('vrm_auth_token') || localStorage.getItem('token');
      const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      fetch(`${API_BASE_URL}/settings/meta-ads/config`, { headers: authHeaders })
        .then(r => r.json())
        .then(res => {
          if (res?.success && res.data) {
            setIntegrationFormValues(prev => ({
              ...prev,
              meta_ads: {
                ...prev.meta_ads,
                businessId: res.data.businessId || prev.meta_ads?.businessId || '',
                adAccountId: res.data.adAccountId || prev.meta_ads?.adAccountId || '',
                pixelId: res.data.pixelId || prev.meta_ads?.pixelId || '',
                autoIngestCandidates: res.data.autoIngestCandidates ?? prev.meta_ads?.autoIngestCandidates ?? false,
                targetJobPost: res.data.targetJobPost || prev.meta_ads?.targetJobPost || ''
              }
            }));
          }
        })
        .catch(() => {});
    }

    if (item.id === 'biometrics') {
      setBiometricModalTab(isBiometricAdmsEnabled ? 'adms' : 'device_ip');
      const token = sessionStorage.getItem('vrm_auth_token') || localStorage.getItem('vrm_auth_token') || localStorage.getItem('token');
      const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      fetch(`${API_BASE_URL}/settings/biometrics/config`, { headers: authHeaders })
        .then(r => r.json())
        .then(res => {
          if (res?.success && res.data) {
            setIntegrationFormValues(prev => ({
              ...prev,
              biometrics: {
                ...prev.biometrics,
                deviceIp: res.data.deviceIp || prev.biometrics?.deviceIp || '',
                devicePort: res.data.devicePort ? String(res.data.devicePort) : (prev.biometrics?.devicePort || '4370'),
                syncIntervalMins: res.data.syncIntervalMins || prev.biometrics?.syncIntervalMins || 15,
                deviceBrand: res.data.deviceBrand || prev.biometrics?.deviceBrand || '',
                autoSyncMusterRoll: res.data.autoSyncMusterRoll ?? prev.biometrics?.autoSyncMusterRoll ?? false
              }
            }));
          }
        })
        .catch(() => {});
    }

    if (item.id === 'tally_zoho') {
      const token = sessionStorage.getItem('vrm_auth_token') || localStorage.getItem('vrm_auth_token') || localStorage.getItem('token');
      const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      fetch(`${API_BASE_URL}/settings/accounting/config`, { headers: authHeaders })
        .then(r => r.json())
        .then(res => {
          if (res?.success && res.data) {
            setIntegrationFormValues(prev => ({
              ...prev,
              tally_zoho: {
                ...prev.tally_zoho,
                accountingProvider: res.data.accountingProvider || prev.tally_zoho?.accountingProvider || 'Tally Prime XML Server',
                serverEndpoint: res.data.serverEndpoint || prev.tally_zoho?.serverEndpoint || '',
                companyNameInTally: res.data.companyNameInTally || prev.tally_zoho?.companyNameInTally || '',
                autoSyncFrequency: res.data.autoSyncFrequency || prev.tally_zoho?.autoSyncFrequency || 'Monthly on Payroll Close'
              }
            }));
          }
        })
        .catch(() => {});
    }

    if (item.id === 'whatsapp') {
      customerService.getWhatsAppConfig()
        .then(cfg => {
          if (cfg) {
            setIntegrationFormValues(prev => ({
              ...prev,
              whatsapp: {
                ...prev.whatsapp,
                phoneNumberId: prev.whatsapp?.phoneNumberId || cfg.phoneNumberId || '',
                wabaId: prev.whatsapp?.wabaId || cfg.wabaId || '',
              }
            }));
          }
        })
        .catch(() => {});
    }

    if (item.id === 'google_maps') {
      const currentStoredKey = getStoredGoogleMapsApiKey() || '';
      setIntegrationFormValues(prev => ({
        ...prev,
        google_maps: {
          apiKey: prev.google_maps?.apiKey || currentStoredKey,
          enableRoadsApi: prev.google_maps?.enableRoadsApi ?? true,
          enableRoutesApi: prev.google_maps?.enableRoutesApi ?? true
        }
      }));
    }

    if (item.id === 'sms_otp_gateway') {
      const token = sessionStorage.getItem('vrm_auth_token') || localStorage.getItem('vrm_auth_token') || localStorage.getItem('token');
      const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      fetch(`${API_BASE_URL}/settings/sms-otp/config`, { headers: authHeaders })
        .then(r => r.json())
        .then(res => {
          if (res?.success && res.data) {
            setIntegrationFormValues(prev => ({
              ...prev,
              sms_otp_gateway: {
                provider: res.data.provider || 'MSG91',
                apiEndpoint: res.data.apiEndpoint || 'https://control.msg91.com/api/v5/otp',
                senderId: res.data.senderId || '',
                dltEntityId: res.data.dltEntityId || '',
                dltTemplateId: res.data.dltTemplateId || '',
                apiKey: res.data.hasApiKey ? '••••••••••••••••' : '',
                enabled: Boolean(res.data.enabled),
                isVerified: Boolean(res.data.isVerified)
              }
            }));
          }
        })
        .catch(() => {});
    }

    setTouchedFields({});
    setActiveModalIntegration(item);
    setTestResult(null);
    setIsTestingConnection(false);
  };

  // Handle Saving Configuration
  const handleSaveModalConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeModalIntegration) return;

    const id = activeModalIntegration.id;

    // 1. Strict validation check using shared integration validator
    const formErrors = getFormErrors(id);
    if (Object.keys(formErrors).length > 0) {
      const markTouched: Record<string, boolean> = {};
      activeModalIntegration.configFields.forEach(f => {
        markTouched[`${id}_${f.key}`] = true;
      });
      setTouchedFields(prev => ({ ...prev, ...markTouched }));
      const firstErr = Object.values(formErrors)[0];
      triggerToast(firstErr, 'error');
      setTestResult({
        success: false,
        message: firstErr
      });
      return; // Reject invalid values before saving!
    }

    const token = sessionStorage.getItem('vrm_auth_token') || localStorage.getItem('vrm_auth_token') || localStorage.getItem('token');
    const authHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    };

    // 2. WhatsApp Business Cloud API
    if (id === 'whatsapp') {
      const wVals = integrationFormValues['whatsapp'] || {};
      const phoneId = String(wVals.phoneNumberId || '').trim();
      const wabaId = String(wVals.wabaId || '').trim();
      const accessToken = String(wVals.accessToken || '').trim();
      const webhookSecret = String(wVals.webhookSecret || '').trim();

      try {
        await customerService.saveWhatsAppConfig({
          phoneNumberId: phoneId,
          wabaId,
          accessToken,
          webhookSecret
        });

        const nextFormValues = {
          ...integrationFormValues,
          whatsapp: {
            ...wVals,
            phoneNumberId: phoneId,
            wabaId,
            webhookSecret
          }
        };
        setIntegrationFormValues(nextFormValues);
        localStorage.setItem('vrm_enterprise_integrations_v6', JSON.stringify(nextFormValues));

        recordAuditLog(
          'WhatsApp Business Cloud API',
          '#25D366',
          'Configuration Saved & Verified',
          `Phone ID ${phoneId} and WABA ID ${wabaId} verified and saved to PostgreSQL.`
        );

        triggerToast('WhatsApp Business Cloud API configuration saved and verified', 'success');
        setActiveModalIntegration(null);
      } catch (err: any) {
        setTestResult({
          success: false,
          message: err.message || 'Failed to verify WhatsApp credentials with Meta Graph API.'
        });
        triggerToast(err.message || 'Meta verification failed. Configuration not saved.', 'error');
      }
      return;
    }

    // 3. Meta Ads (Facebook & Instagram Lead Sync)
    if (id === 'meta_ads') {
      const mVals = integrationFormValues['meta_ads'] || {};
      const businessId = String(mVals.businessId || '').trim();
      const adAccountId = String(mVals.adAccountId || '').trim();
      const pageAccessToken = String(mVals.pageAccessToken || '').trim();
      const pixelId = String(mVals.pixelId || '').trim();

      try {
        const res = await fetch(`${API_BASE_URL}/settings/meta-ads/config`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            businessId,
            adAccountId,
            pageAccessToken,
            pixelId: pixelId || undefined,
            autoIngestCandidates: mVals.autoIngestCandidates ?? true,
            targetJobPost: mVals.targetJobPost || undefined
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          throw new Error(data.error?.message || data.message || 'Failed to persist Meta Ads configuration in PostgreSQL');
        }

        const nextFormValues = {
          ...integrationFormValues,
          meta_ads: {
            ...mVals,
            businessId,
            adAccountId,
            pixelId,
            autoIngestCandidates: mVals.autoIngestCandidates ?? true,
            targetJobPost: mVals.targetJobPost || ''
          }
        };
        setIntegrationFormValues(nextFormValues);
        localStorage.setItem('vrm_enterprise_integrations_v6', JSON.stringify(nextFormValues));

        recordAuditLog(
          'Meta Ads (Facebook & Instagram)',
          '#0081FB',
          'Configuration Saved',
          `Business Manager ID ${businessId} and Ad Account ID ${adAccountId} safely saved to PostgreSQL.`
        );

        triggerToast('Meta Ads configuration saved & safely persisted in PostgreSQL', 'success');
        setActiveModalIntegration(null);
      } catch (err: any) {
        setTestResult({ success: false, message: err.message || 'Failed to save Meta Ads configuration' });
        triggerToast(err.message || 'Failed to save Meta Ads configuration', 'error');
      }
      return;
    }

    // 4. Biometric Attendance Hardware Gateway
    if (id === 'biometrics') {
      const bVals = integrationFormValues['biometrics'] || {};
      const deviceIp = String(bVals.deviceIp || '').trim();
      const devicePort = Number(bVals.devicePort) || 4370;
      const syncIntervalMins = Number(bVals.syncIntervalMins) || 15;
      const deviceBrand = String(bVals.deviceBrand || '').trim();

      try {
        const res = await fetch(`${API_BASE_URL}/settings/biometrics/config`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            deviceIp,
            devicePort,
            syncIntervalMins,
            deviceBrand,
            autoSyncMusterRoll: bVals.autoSyncMusterRoll ?? true
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          throw new Error(data.error?.message || data.message || 'Failed to persist Biometrics configuration in PostgreSQL');
        }

        const nextFormValues = {
          ...integrationFormValues,
          biometrics: {
            ...bVals,
            deviceIp,
            devicePort: String(devicePort),
            syncIntervalMins,
            deviceBrand,
            autoSyncMusterRoll: bVals.autoSyncMusterRoll ?? true
          }
        };
        setIntegrationFormValues(nextFormValues);
        localStorage.setItem('vrm_enterprise_integrations_v6', JSON.stringify(nextFormValues));

        updateIntegrationsConfig({
          ...integrationsConfig,
          biometricDevice: {
            ...integrationsConfig.biometricDevice,
            ipAddress: deviceIp,
            port: devicePort,
            syncIntervalMins,
            status: connectionStatuses['biometrics'] === 'connected' ? 'Connected' : 'Disconnected'
          }
        });

        recordAuditLog(
          'Biometric Hardware Gateway',
          '#0E7490',
          'Configuration Saved',
          `Biometric terminal ${deviceIp}:${devicePort} (${deviceBrand}) safely saved to PostgreSQL.`
        );

        triggerToast('Biometric terminal configuration saved & safely persisted in PostgreSQL', 'success');
        setActiveModalIntegration(null);
      } catch (err: any) {
        setTestResult({ success: false, message: err.message || 'Failed to save Biometrics configuration' });
        triggerToast(err.message || 'Failed to save Biometrics configuration', 'error');
      }
      return;
    }

    // 5. Google Workspace / Gmail SMTP
    if (id === 'google_workspace') {
      const gVals = integrationFormValues['google_workspace'] || {};
      const host = String(gVals.smtpHost || '').trim() || 'smtp.gmail.com';
      const port = Number(gVals.smtpPort) || 587;
      const senderEmail = String(gVals.senderEmail || '').trim();
      const rawPass = String(gVals.appPassword || '').replace(/\s+/g, '').trim();
      const cleanPass = rawPass.includes('•') ? '' : rawPass;

      try {
        const res = await authService.authFetch(`${API_BASE_URL}/settings/smtp/config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            smtpHost: host,
            smtpPort: port,
            senderEmail,
            appPassword: cleanPass
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          throw new Error(data.error?.message || data.message || 'Failed to persist SMTP configuration in PostgreSQL');
        }

        const isLive = Boolean(data.data?.connected ?? data.data?.configured ?? true);
        const nextFormValues = {
          ...integrationFormValues,
          google_workspace: {
            ...gVals,
            smtpHost: host,
            smtpPort: String(port),
            senderEmail,
            hasSavedPassword: Boolean(data.data?.hasPassword ?? true),
            verifiedAt: data.data?.verifiedAt || gVals.verifiedAt || new Date().toISOString(),
            appPassword: data.data?.maskedPassword || '••••••••••••••••',
          }
        };
        setIntegrationFormValues(nextFormValues);
        persistFormValuesWithoutSecrets(nextFormValues);

        setConnectionStatuses(prev => {
          const next = { ...prev, google_workspace: isLive ? ('connected' as const) : ('disconnected' as const) };
          try {
            localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(next));
          } catch {}
          return next;
        });

        recordAuditLog(
          'Google Workspace / Gmail SMTP',
          '#EA4335',
          'Configuration Saved & Connected',
          `SMTP relay ${host}:${port} for ${senderEmail} saved permanently in PostgreSQL.`
        );

        triggerToast('Google Workspace SMTP saved & connected permanently', 'success');
        setActiveModalIntegration(null);
      } catch (err: any) {
        setTestResult({ success: false, message: err.message || 'Failed to save SMTP configuration' });
        triggerToast(err.message || 'Failed to save SMTP configuration', 'error');
      }
      return;
    }

    // 6. Tally Prime & Zoho Books Accounting Sync
    if (id === 'tally_zoho') {
      const tVals = integrationFormValues['tally_zoho'] || {};
      const accountingProvider = tVals.accountingProvider || 'Tally Prime XML Server';
      const serverEndpoint = String(tVals.serverEndpoint || '').trim();
      const companyNameInTally = String(tVals.companyNameInTally || '').trim();
      const autoSyncFrequency = tVals.autoSyncFrequency || 'Monthly on Payroll Close';

      try {
        const res = await fetch(`${API_BASE_URL}/settings/accounting/config`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            accountingProvider,
            serverEndpoint: serverEndpoint || undefined,
            companyNameInTally,
            autoSyncFrequency
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          throw new Error(data.error?.message || data.message || 'Failed to persist Accounting configuration in PostgreSQL');
        }

        const nextFormValues = {
          ...integrationFormValues,
          tally_zoho: {
            ...tVals,
            accountingProvider,
            serverEndpoint,
            companyNameInTally,
            autoSyncFrequency
          }
        };
        setIntegrationFormValues(nextFormValues);
        localStorage.setItem('vrm_enterprise_integrations_v6', JSON.stringify(nextFormValues));

        recordAuditLog(
          'Tally Prime & Zoho Books Sync',
          '#F59E0B',
          'Configuration Saved',
          `${accountingProvider} for ${companyNameInTally} safely saved to PostgreSQL.`
        );

        triggerToast('Accounting integration configuration saved & safely persisted in PostgreSQL', 'success');
        setActiveModalIntegration(null);
      } catch (err: any) {
        setTestResult({ success: false, message: err.message || 'Failed to save Accounting configuration' });
        triggerToast(err.message || 'Failed to save Accounting configuration', 'error');
      }
      return;
    }

    // 7. Google Gemini AI & BUSINZ Chat Bot
    if (id === 'gemini_ai') {
      const gKey = cleanApiKey(integrationFormValues['gemini_ai']?.apiKey || geminiKey || '');
      const rawModel = integrationFormValues['gemini_ai']?.model || geminiModel || 'gemini-3.5-flash-lite';
      const gModel = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-1.5-pro'].includes(rawModel) || rawModel.includes('3.6-flash') ? 'gemini-3.5-flash-lite' : rawModel;
      const gOcrModel = integrationFormValues['gemini_ai']?.ocrModel || getStoredGeminiOcrModel() || DEFAULT_GEMINI_OCR_MODEL;

      try {
        await syncApiKeyToBackend(gKey, gModel, gOcrModel);
      } catch (err: any) {
        setTestResult({ success: false, message: err.message || 'Gemini configuration was not saved.' });
        triggerToast(err.message || 'Gemini configuration was not saved.', 'error');
        return;
      }

      const activeSavedKey = (gKey && !gKey.includes('...')) ? gKey : (geminiKey || getStoredGeminiApiKey() || 'AQ.••••••••••••');
      if (gKey && !gKey.includes('...')) {
        setStoredGeminiApiKey(gKey);
      }
      setStoredGeminiModel(gModel);
      setStoredGeminiOcrModel(gOcrModel);
      setGeminiKey(activeSavedKey);
      setGeminiModel(gModel);
      setGeminiOcrModel(gOcrModel);

      setConnectionStatuses(prev => {
        const next = { ...prev, gemini_ai: 'connected' as const };
        localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(next));
        return next;
      });

      const nextFormValues = {
        ...integrationFormValues,
        gemini_ai: {
          ...integrationFormValues['gemini_ai'],
          apiKey: activeSavedKey,
          model: gModel,
          ocrModel: gOcrModel
        }
      };
      setIntegrationFormValues(nextFormValues);
      localStorage.setItem('vrm_enterprise_integrations_v6', JSON.stringify(nextFormValues));

      recordAuditLog(
        activeModalIntegration.name,
        activeModalIntegration.brandColor,
        'Configuration Saved',
        'Google Gemini AI credentials saved and model preferences updated in PostgreSQL.'
      );
      triggerToast('Google Gemini AI configuration saved and connected', 'success');
      setActiveModalIntegration(null);
      return;
    }

    // 8. Google Maps Platform & Live GPS Field Tracking
    if (id === 'google_maps') {
      const gmVals = integrationFormValues['google_maps'] || {};
      const apiKey = String(gmVals.apiKey || '').trim();
      const enableRoadsApi = gmVals.enableRoadsApi ?? true;
      const enableRoutesApi = gmVals.enableRoutesApi ?? true;

      setStoredGoogleMapsApiKey(apiKey);

      const nextFormValues = {
        ...integrationFormValues,
        google_maps: {
          ...gmVals,
          apiKey,
          enableRoadsApi,
          enableRoutesApi
        }
      };
      setIntegrationFormValues(nextFormValues);
      localStorage.setItem('vrm_enterprise_integrations_v6', JSON.stringify(nextFormValues));

      setConnectionStatuses(prev => {
        const next: Record<string, 'connected' | 'disconnected' | 'syncing'> = {
          ...prev,
          google_maps: (apiKey ? 'connected' : 'disconnected') as 'connected' | 'disconnected'
        };
        localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(next));
        return next;
      });

      recordAuditLog(
        activeModalIntegration.name,
        activeModalIntegration.brandColor,
        'Configuration Saved',
        apiKey ? 'Google Maps Platform API key securely saved and activated.' : 'Google Maps configuration cleared.'
      );
      triggerToast(apiKey ? 'Google Maps Platform API key saved & activated' : 'Google Maps configuration saved', 'success');
      setActiveModalIntegration(null);
      return;
    }

    // 9. Indian DLT SMS OTP Gateway
    if (id === 'sms_otp_gateway') {
      const sVals = integrationFormValues['sms_otp_gateway'] || {};
      try {
        const res = await fetch(`${API_BASE_URL}/settings/sms-otp/config`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            provider: sVals.provider || 'MSG91',
            apiEndpoint: sVals.apiEndpoint || 'https://control.msg91.com/api/v5/otp',
            senderId: sVals.senderId || '',
            dltEntityId: sVals.dltEntityId || '',
            dltTemplateId: sVals.dltTemplateId || '',
            apiKey: sVals.apiKey || '',
            enabled: Boolean(sVals.enabled),
            isVerified: Boolean(sVals.isVerified)
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          throw new Error(data.error?.message || data.message || 'Failed to save SMS OTP provider configuration');
        }
        const isLive = Boolean(data.data?.enabled && data.data?.isConfigured);
        setConnectionStatuses(prev => ({
          ...prev,
          sms_otp_gateway: isLive ? 'connected' : 'disconnected'
        }));
        recordAuditLog(
          activeModalIntegration.name,
          activeModalIntegration.brandColor,
          'SMS DLT Configuration Saved',
          `Provider ${sVals.provider || 'MSG91'} (Sender ID: ${sVals.senderId}) saved with encrypted credentials.`
        );
        triggerToast('SMS OTP provider configuration saved securely', 'success');
        setActiveModalIntegration(null);
      } catch (err: any) {
        setTestResult({ success: false, message: err.message || 'Failed to save SMS provider configuration' });
        triggerToast(err.message || 'Failed to save SMS provider configuration', 'error');
      }
      return;
    }

    // Default Fallback
    triggerToast(`${activeModalIntegration.name} configuration saved`, 'success');
    setActiveModalIntegration(null);
  };

  // Helper to record activity log
  const recordAuditLog = (serviceName: string, brandColor: string, event: string, detail: string, status: string = 'Active (200 OK)') => {
    const newLog = {
      service: serviceName,
      color: brandColor,
      event,
      detail,
      time: 'Just now',
      status
    };
    setActivityLogs(prev => {
      const nextLogs = [newLog, ...prev.slice(0, 19)];
      try {
        localStorage.setItem('vrm_integration_logs_v1', JSON.stringify(nextLogs));
      } catch (e) {}
      return nextLogs;
    });
  };

  // Handle Simulated / Live Test Connection with Verified Handshake
  const handleTestConnection = async () => {
    if (!activeModalIntegration) return;

    // Validate configuration first before running connection test
    const formErrors = getFormErrors(activeModalIntegration.id);
    if (Object.keys(formErrors).length > 0) {
      const markTouched: Record<string, boolean> = {};
      activeModalIntegration.configFields.forEach(f => {
        markTouched[`${activeModalIntegration.id}_${f.key}`] = true;
      });
      setTouchedFields(prev => ({ ...prev, ...markTouched }));
      const firstErr = Object.values(formErrors)[0];
      setTestResult({
        success: false,
        message: `Validation Error: ${firstErr}`
      });
      triggerToast(firstErr, 'error');
      return;
    }

    setIsTestingConnection(true);
    setTestResult(null);

    const token = sessionStorage.getItem('vrm_auth_token') || localStorage.getItem('vrm_auth_token') || localStorage.getItem('token');
    const authHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    };

    // 1. Google Gemini AI Verification
    if (activeModalIntegration.id === 'gemini_ai') {
      const key = cleanApiKey(integrationFormValues['gemini_ai']?.apiKey || geminiKey || '');
      if (!key) {
        setIsTestingConnection(false);
        setTestResult({ success: false, message: 'Please enter a valid Google AI Studio API Key.' });
        return;
      }
      if (key.startsWith('ya29.') || key.startsWith('GOCSPX-') || key.includes('.apps.googleusercontent.com')) {
        setIsTestingConnection(false);
        setTestResult({
          success: false,
          message: 'Invalid credential format: You entered an OAuth Client ID or secret instead of an API Key. Please provide your Gemini API key (starts with "AQ." or "AIzaSy...").'
        });
        return;
      }
      try {
        const models: GeminiModelInfo[] = await listGeminiModels(key);
        const noteMsg = '';
        setAvailableGeminiModels(models);
        setIsTestingConnection(false);
        const currentModel = integrationFormValues['gemini_ai']?.model || geminiModel || 'gemini-3.5-flash-lite';
        const currentOcrModel = integrationFormValues['gemini_ai']?.ocrModel || geminiOcrModel || getStoredGeminiOcrModel() || DEFAULT_GEMINI_OCR_MODEL;
        
        const validModel = models.some(m => m.name === currentModel) ? currentModel : (models.find(m => m.name === 'gemini-3.5-flash-lite')?.name || models[0]?.name || 'gemini-3.5-flash-lite');
        if (!validModel) throw new Error('Google returned no generateContent-capable models for this key.');

        setStoredGeminiModel(validModel);
        setStoredGeminiOcrModel(currentOcrModel);
        setGeminiKey('');
        setGeminiModel(validModel);
        setGeminiOcrModel(currentOcrModel);
        await syncApiKeyToBackend(key, validModel, currentOcrModel);

        const nextStatuses = { ...connectionStatuses, gemini_ai: 'connected' as const };
        setConnectionStatuses(nextStatuses);
        localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(nextStatuses));

        recordAuditLog(
          activeModalIntegration.name,
          activeModalIntegration.brandColor,
          'Live Handshake Verified',
          `Connected to Google Gemini API (${models.length} models available). BUSINZ Chat Bot is live and listening.${noteMsg}`,
          'Active (200 OK)'
        );

        setTestResult({
          success: true,
          message: `Connection successful! Verified ${models.length} models and automatically connected Google Gemini AI & BUSINZ Chat Bot.${noteMsg}`
        });
        return;
      } catch (err: any) {
        setIsTestingConnection(false);
        setTestResult({
          success: false,
          message: err.message || 'Gemini API authentication failed. Please verify your key.'
        });
        return;
      }
    }

    // 2. Google Workspace SMTP Live Verification (persists connected=true in PostgreSQL)
    if (activeModalIntegration.id === 'google_workspace') {
      const gVals = integrationFormValues['google_workspace'] || {};
      const host = String(gVals.smtpHost || '').trim() || 'smtp.gmail.com';
      const email = String(gVals.senderEmail || '').trim();
      const rawPass = String(gVals.appPassword || '').replace(/\s+/g, '').trim();
      const pass = rawPass.includes('•') ? '' : rawPass;
      const port = Number(gVals.smtpPort) || 587;
      const testRecipient = String(gVals.testRecipientEmail || '').trim();

      try {
        const res = await authService.authFetch(`${API_BASE_URL}/settings/smtp/test-connection`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            smtpHost: host,
            smtpPort: port,
            senderEmail: email,
            appPassword: pass,
            testRecipientEmail: testRecipient || undefined,
          })
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) {
          throw new Error(data.error?.message || data.message || 'SMTP Authentication failed');
        }

        setIsTestingConnection(false);
        setConnectionStatuses(prev => {
          const next = { ...prev, google_workspace: 'connected' as const };
          try {
            localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(next));
          } catch {}
          return next;
        });

        const nextFormValues = {
          ...integrationFormValues,
          google_workspace: {
            ...gVals,
            smtpHost: host,
            smtpPort: String(port),
            senderEmail: email,
            hasSavedPassword: true,
            verifiedAt: data.data?.verifiedAt || new Date().toISOString(),
            appPassword: data.data?.maskedPassword || '••••••••••••••••',
          }
        };
        setIntegrationFormValues(nextFormValues);
        persistFormValuesWithoutSecrets(nextFormValues);

        recordAuditLog(
          'Google Workspace / Gmail SMTP',
          '#EA4335',
          'SMTP Handshake Verified & Connected',
          data.message || `Authenticated with ${host}:${port} for sender ${email}. Connection persisted permanently until disconnected.`,
          'Active (200 OK)'
        );
        setTestResult({
          success: true,
          message: data.message || 'Connection successful! SMTP relay verified and permanently connected until disconnected.'
        });
        return;
      } catch (err: any) {
        setIsTestingConnection(false);
        setTestResult({
          success: false,
          message: err.message || 'SMTP Authentication failed. Please verify your host, port, email, and 16-digit Google App Password.'
        });
        return;
      }
    }

    // 3. Biometric Terminal Hardware Gateway Verification
    if (activeModalIntegration.id === 'biometrics') {
      const bVals = integrationFormValues['biometrics'] || {};
      const ip = String(bVals.deviceIp || '').trim();
      const port = Number(bVals.devicePort) || 4370;
      const brand = String(bVals.deviceBrand || '').trim();

      try {
        const res = await fetch(`${API_BASE_URL}/settings/biometrics/test-connection`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            deviceIp: ip,
            devicePort: port,
            deviceBrand: brand
          })
        });

        const data = await res.json().catch(() => ({}));
        setIsTestingConnection(false);

        if (!res.ok || data.success === false) {
          const isLan = data.error?.code === 'LAN_DEVICE_UNREACHABLE' || data.lanDevice;
          setTestResult({
            success: false,
            message: data.error?.message || data.message || 'Biometric hardware connection failed'
          });
          if (isLan) {
            triggerToast('LAN Device: Direct cloud access requires local VPN / Agent', 'info');
          }
          return;
        }

        const nextStatuses = { ...connectionStatuses, biometrics: 'connected' as const };
        setConnectionStatuses(nextStatuses);
        localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(nextStatuses));

        recordAuditLog(
          'Biometric Hardware Gateway',
          '#0E7490',
          'Hardware Gateway Verified',
          data.message || `TCP/IP socket connected to ${ip}:${port}. Real-time punch listener active.`,
          'Active (200 OK)'
        );
        setTestResult({
          success: true,
          message: data.message || `Connection successful! Biometric terminal at ${ip}:${port} connected.`
        });
        return;
      } catch (err: any) {
        setIsTestingConnection(false);
        setTestResult({
          success: false,
          message: err.message || 'Biometric hardware connection failed. Please check IP and port.'
        });
        return;
      }
    }

    // 4. WhatsApp Business Cloud API Verification
    if (activeModalIntegration.id === 'whatsapp') {
      const wVals = integrationFormValues['whatsapp'] || {};
      const phoneId = String(wVals.phoneNumberId || '').trim();
      const wabaId = String(wVals.wabaId || '').trim();
      const accessToken = String(wVals.accessToken || '').trim();
      const webhookSecret = String(wVals.webhookSecret || '').trim();

      try {
        const result = await customerService.testWhatsAppConnection({
          phoneNumberId: phoneId,
          wabaId,
          accessToken,
          webhookSecret
        });

        setIsTestingConnection(false);
        const nextStatuses = { ...connectionStatuses, whatsapp: 'connected' as const };
        setConnectionStatuses(nextStatuses);
        localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(nextStatuses));

        recordAuditLog(
          'WhatsApp Business Cloud API',
          '#25D366',
          'Meta Cloud API Handshake Verified',
          `Verified with Meta Cloud API (${result.verifiedNumber || phoneId}). Live messaging active.`,
          'Active (200 OK)'
        );
        setTestResult({
          success: true,
          message: result.message || `Connection successful! WhatsApp Business Cloud API verified and connected (${result.verifiedNumber || phoneId}).`
        });
      } catch (err: any) {
        setIsTestingConnection(false);
        setTestResult({
          success: false,
          message: err.message || 'Meta Cloud API connection test failed. Please verify credentials.'
        });
      }
      return;
    }

    // 5. Meta Lead Ads Verification
    if (activeModalIntegration.id === 'meta_ads') {
      const mVals = integrationFormValues['meta_ads'] || {};
      const businessId = String(mVals.businessId || '').trim();
      const adAccountId = String(mVals.adAccountId || '').trim();
      const pageAccessToken = String(mVals.pageAccessToken || '').trim();

      try {
        const res = await fetch(`${API_BASE_URL}/settings/meta-ads/test-connection`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            businessId,
            adAccountId,
            pageAccessToken
          })
        });

        const data = await res.json().catch(() => ({}));
        setIsTestingConnection(false);

        if (!res.ok || data.success === false) {
          throw new Error(data.error?.message || data.message || 'Meta Ads API verification failed');
        }

        const nextStatuses = { ...connectionStatuses, meta_ads: 'connected' as const };
        setConnectionStatuses(nextStatuses);
        localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(nextStatuses));

        recordAuditLog(
          'Meta Ads (Facebook & Instagram)',
          '#0081FB',
          'Graph API Lead Sync Verified',
          data.message || `Ad Account ${adAccountId} verified via Meta Graph API. Real-time applicant lead ingestion active.`,
          'Active (200 OK)'
        );
        setTestResult({
          success: true,
          message: data.message || 'Connection successful! Meta Lead Ads webhook and Graph API connected.'
        });
        return;
      } catch (err: any) {
        setIsTestingConnection(false);
        setTestResult({
          success: false,
          message: err.message || 'Meta Ads API verification failed. Please verify credentials.'
        });
        return;
      }
    }

    // 6. Tally Prime & Zoho Books Verification
    if (activeModalIntegration.id === 'tally_zoho') {
      const tVals = integrationFormValues['tally_zoho'] || {};
      const accountingProvider = tVals.accountingProvider || 'Tally Prime XML Server';
      const serverEndpoint = String(tVals.serverEndpoint || '').trim();
      const companyNameInTally = String(tVals.companyNameInTally || '').trim();

      try {
        const res = await fetch(`${API_BASE_URL}/settings/accounting/test-connection`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            accountingProvider,
            serverEndpoint: serverEndpoint || undefined,
            companyNameInTally
          })
        });

        const data = await res.json().catch(() => ({}));
        setIsTestingConnection(false);

        if (!res.ok || data.success === false) {
          const isLan = data.error?.code === 'LAN_ENDPOINT_UNREACHABLE' || data.lanEndpoint;
          setTestResult({
            success: false,
            message: data.error?.message || data.message || 'Accounting connection failed'
          });
          if (isLan) {
            triggerToast('LAN Endpoint: Direct cloud access requires local VPN / Bridge Agent', 'info');
          }
          return;
        }

        const nextStatuses = { ...connectionStatuses, tally_zoho: 'connected' as const };
        setConnectionStatuses(nextStatuses);
        localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(nextStatuses));

        recordAuditLog(
          'Tally Prime & Zoho Books Sync',
          '#F59E0B',
          'Accounting Gateway Verified',
          data.message || `Accounting endpoint verified for ${companyNameInTally}. Payroll journal push active.`,
          'Active (200 OK)'
        );
        setTestResult({
          success: true,
          message: data.message || 'Connection successful! Accounting ledger sync connected.'
        });
        return;
      } catch (err: any) {
        setIsTestingConnection(false);
        setTestResult({
          success: false,
          message: err.message || 'Accounting connection test failed.'
        });
        return;
      }
    }

    // 7. Indian DLT SMS OTP Gateway Verification
    if (activeModalIntegration.id === 'sms_otp_gateway') {
      const sVals = integrationFormValues['sms_otp_gateway'] || {};
      try {
        const res = await fetch(`${API_BASE_URL}/settings/sms-otp/test-connection`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            provider: sVals.provider || 'MSG91',
            apiEndpoint: sVals.apiEndpoint || 'https://control.msg91.com/api/v5/otp',
            senderId: sVals.senderId || '',
            dltEntityId: sVals.dltEntityId || '',
            dltTemplateId: sVals.dltTemplateId || '',
            apiKey: sVals.apiKey || ''
          })
        });
        const data = await res.json().catch(() => ({}));
        setIsTestingConnection(false);
        if (!res.ok || !data.success) {
          setTestResult({
            success: false,
            message: data.error?.message || data.message || 'SMS provider verification failed'
          });
          return;
        }
        setIntegrationFormValues(prev => ({
          ...prev,
          sms_otp_gateway: {
            ...prev.sms_otp_gateway,
            isVerified: true
          }
        }));
        setTestResult({
          success: true,
          message: data.message || 'SMS OTP Gateway & Indian DLT parameters verified successfully.'
        });
        return;
      } catch (err: any) {
        setIsTestingConnection(false);
        setTestResult({
          success: false,
          message: err.message || 'SMS provider verification failed.'
        });
        return;
      }
    }

    // Fallback for any other integration
    setIsTestingConnection(false);
    triggerToast(`Connection test completed for ${activeModalIntegration.name}`, 'info');
  };

  // Update a field inside the current active integration form with real-time dynamic auto-persistence
  const handleFieldChange = (integrationId: string, fieldKey: string, value: any) => {
    // For WhatsApp Phone Number ID & WABA ID: trim accidental surrounding whitespace while strictly preserving as string
    let finalValue = value;
    if (integrationId === 'whatsapp') {
      if (typeof value === 'string') {
        finalValue = value.trim();
      }
    }

    setIntegrationFormValues(prev => {
      const updated = {
        ...prev,
        [integrationId]: {
          ...(prev[integrationId] || {}),
          [fieldKey]: finalValue
        }
      };
      // Auto-save form values into localStorage (without secrets) on every edit/paste
      persistFormValuesWithoutSecrets(updated);
      return updated;
    });

    // 1. Real-time dynamic sync logic for Google Gemini AI
    if (integrationId === 'gemini_ai') {
      if (fieldKey === 'apiKey') {
        const cleaned = cleanApiKey(value || '');
        setGeminiKey(cleaned);
        if (cleaned && !cleaned.includes('...')) {
          setStoredGeminiApiKey(cleaned);
        }
      } else if (fieldKey === 'model') {
        setGeminiModel(value);
      } else if (fieldKey === 'ocrModel') {
        setGeminiOcrModel(value);
      }
    }

    // 2. Real-time dynamic sync for Biometric hardware
    if (integrationId === 'biometrics') {
      const bVals = { ...(integrationFormValues['biometrics'] || {}), [fieldKey]: value };
      if (bVals.deviceIp) {
        updateIntegrationsConfig({
          ...integrationsConfig,
          biometricDevice: {
            ...integrationsConfig.biometricDevice,
            ipAddress: bVals.deviceIp,
            port: Number(bVals.devicePort) || 4370,
            syncIntervalMins: Number(bVals.syncIntervalMins) || 15,
            status: 'Connected'
          }
        });
      }
    }

    // 3. Dynamic real-time auto-evaluation of connection status
    setTimeout(() => {
      // WhatsApp & Google Workspace SMTP connections are strictly persisted & verified on backend
      if (integrationId === 'whatsapp' || integrationId === 'google_workspace') {
        return;
      }
      const currentVals = {
        ...(integrationFormValues[integrationId] || {}),
        [fieldKey]: value
      };
      const isConnected = computeIntegrationConnected(integrationId, currentVals);
      const nextStatus = isConnected ? ('connected' as const) : ('disconnected' as const);

      setConnectionStatuses(prev => {
        if (prev[integrationId] === nextStatus) return prev;
        const next = { ...prev, [integrationId]: nextStatus };
        try {
          localStorage.setItem('vrm_integration_statuses_v3', JSON.stringify(next));
        } catch (e) {}
        return next;
      });
    }, 40);
  };

  return (
    <div className="intg-root">
      {/* Toast Notification Alert */}
      {toastMessage && (
        <div style={{
          position: 'fixed',
          top: '24px',
          right: '24px',
          zIndex: 99999,
          backgroundColor: toastMessage.type === 'error' ? '#DC2626' : '#0E7490',
          color: '#FFFFFF',
          padding: '11px 18px',
          borderRadius: '10px',
          boxShadow: '0 10px 25px -5px rgba(15, 23, 42, 0.22)',
          display: 'flex',
          alignItems: 'center',
          gap: '9px',
          fontWeight: 600,
          fontSize: '0.84rem',
          animation: 'fadeIn 0.2s ease-in-out'
        }}>
          {toastMessage.type === 'error' ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
          <span>{toastMessage.text}</span>
        </div>
      )}

      {/* ======================================================== */}
      {/* INTEGRATIONS DIRECTORY (CLEAN MINIMAL CARDS)             */}
      {/* ======================================================== */}
      {(() => {
        const isGrandfatheredTenant = Boolean(currentUser?.isGrandfathered || (currentUser?.companyId || currentUser?.company_id || 'company-a') === 'company-a');
        const enabledModSet = Array.isArray(currentUser?.enabledModules) ? new Set(currentUser.enabledModules) : null;
        const visibleIntegrations =
          isGrandfatheredTenant || !enabledModSet
            ? INTEGRATIONS
            : INTEGRATIONS.filter((item) => enabledModSet.has(`integration_${item.id}`));

        if (visibleIntegrations.length === 0) {
          return (
            <div style={{ background: '#FFFFFF', borderRadius: 16, border: '1px solid #E7ECF3', padding: '32px 24px', textAlign: 'center', color: '#64748B' }}>
              <div style={{ fontWeight: 700, fontSize: '0.96rem', color: '#1E293B', marginBottom: 6 }}>
                No Integrations Enabled on Current Plan
              </div>
              <div style={{ fontSize: '0.84rem' }}>
                Contact your BUSINZ Platform Administrator to enable integrations for this workspace.
              </div>
            </div>
          );
        }

        return (
      <div className="intg-grid">
        {visibleIntegrations.map(item => {
          const IconComponent = item.icon;
          const isConnected = item.status === 'connected';
          const compactSync = item.lastSynced
            .replace(/^Connected\s*&\s*Verified\s*\(PostgreSQL\)$/i, 'Verified')
            .replace(/^Disabled until configured$/i, 'Not configured');

          return (
            <div key={item.id} className="intg-card">
              <div>
                <div className="intg-card-header">
                  <div className="intg-card-identity">
                    <div className={`intg-icon-box ${isConnected ? 'is-connected' : ''}`}>
                      <IconComponent size={19} strokeWidth={1.9} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <h3 className="intg-card-title">{item.name}</h3>
                      <span className="intg-card-cat">{item.categoryLabel}</span>
                    </div>
                  </div>

                  <span className={`intg-status-pill ${isConnected ? 'is-connected' : ''}`}>
                    <span className="intg-status-dot" />
                    {isConnected ? 'Connected' : 'Not connected'}
                  </span>
                </div>

                <p className="intg-card-desc" title={item.description}>
                  {item.description}
                </p>
              </div>

              <div className="intg-card-footer">
                <span className="intg-sync-meta" title={item.lastSynced}>
                  {compactSync}
                </span>

                <div className="intg-card-actions">
                  <button
                    type="button"
                    onClick={() => handleToggleConnection(item.id)}
                    className={`intg-btn-toggle ${isConnected ? 'is-disconnect' : ''}`}
                  >
                    {isConnected ? 'Disconnect' : 'Connect'}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleOpenConfig(item)}
                    className="intg-btn-configure"
                  >
                    <Settings2 size={13} />
                    <span>Configure</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
        );
      })()}

      {/* ======================================================== */}
      {/* UNIVERSAL CONFIGURATION MODAL DIALOG                     */}
      {/* ======================================================== */}
      {activeModalIntegration && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(15, 23, 42, 0.55)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 10000,
          padding: '20px'
        }}>
          <div style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '20px',
            width: '100%',
            maxWidth: activeModalIntegration.id === 'biometrics' && isBiometricAdmsEnabled ? '1040px' : '680px',
            maxHeight: '90vh',
            overflow: 'hidden',
            boxShadow: '0 25px 50px -12px rgba(15, 23, 42, 0.25)',
            border: '1px solid #E2E8F0',
            display: 'flex',
            flexDirection: 'column'
          }}>
            {/* Modal Header */}
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '18px 24px',
              borderBottom: '1px solid #E7ECF3',
              backgroundColor: '#FFFFFF',
              flexShrink: 0
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
                <div className={`intg-icon-box ${activeModalIntegration.status === 'connected' ? 'is-connected' : ''}`}>
                  {React.createElement(activeModalIntegration.icon, { size: 19, strokeWidth: 1.9 })}
                </div>
                <div style={{ minWidth: 0 }}>
                  <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: '#0F172A', margin: 0, lineHeight: 1.25 }}>
                    Configure {activeModalIntegration.name}
                  </h3>
                  <span style={{ fontSize: '0.78rem', color: '#64748B', fontWeight: 500, display: 'block', marginTop: '2px' }}>
                    {activeModalIntegration.tagline}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setActiveModalIntegration(null)}
                aria-label="Close"
                style={{
                  background: '#F8FAFC',
                  border: '1px solid #E2E8F0',
                  color: '#64748B',
                  cursor: 'pointer',
                  width: '34px',
                  height: '34px',
                  borderRadius: '10px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}
              >
                <X size={16} />
              </button>
            </div>

            {activeModalIntegration.id === 'biometrics' && isBiometricAdmsEnabled && (
              <div style={{
                display: 'flex',
                gap: '4px',
                padding: '0 24px',
                borderBottom: '1px solid #E7ECF3',
                backgroundColor: '#FFFFFF',
                flexShrink: 0
              }}>
                <button
                  type="button"
                  onClick={() => setBiometricModalTab('adms')}
                  style={{
                    padding: '12px 16px',
                    border: 'none',
                    borderBottom: biometricModalTab === 'adms' ? '2.5px solid #0E7490' : '2.5px solid transparent',
                    background: 'transparent',
                    color: biometricModalTab === 'adms' ? '#0E7490' : '#64748B',
                    fontSize: '0.84rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    marginBottom: '-1px'
                  }}
                >
                  ADMS Device
                </button>
                <button
                  type="button"
                  onClick={() => setBiometricModalTab('device_ip')}
                  style={{
                    padding: '12px 16px',
                    border: 'none',
                    borderBottom: biometricModalTab === 'device_ip' ? '2.5px solid #0E7490' : '2.5px solid transparent',
                    background: 'transparent',
                    color: biometricModalTab === 'device_ip' ? '#0E7490' : '#64748B',
                    fontSize: '0.84rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    marginBottom: '-1px'
                  }}
                >
                  Device IP (Direct LAN / Port)
                </button>
              </div>
            )}

            {activeModalIntegration.id === 'biometrics' && isBiometricAdmsEnabled && biometricModalTab === 'adms' ? (
              <div style={{ padding: '14px 20px 18px', overflowY: 'auto', flex: 1, minHeight: 0, backgroundColor: '#F7F9FC' }}>
                <BiometricSyncPanel mode="adms" />
              </div>
            ) : (
            /* Modal Form Content */
            <form 
              onSubmit={handleSaveModalConfig} 
              autoComplete="off"
              style={{ padding: '20px 24px 24px', display: 'flex', flexDirection: 'column', gap: '16px', overflowY: 'auto', flex: 1, minHeight: 0 }}
            >
              {/* Hidden decoy fields to intercept browser credential autofill */}
              <input type="text" name="decoy_username_prevent_autofill" style={{ display: 'none' }} tabIndex={-1} aria-hidden="true" autoComplete="off" />
              <input type="password" name="decoy_password_prevent_autofill" style={{ display: 'none' }} tabIndex={-1} aria-hidden="true" autoComplete="new-password" />

              {/* Compact Capabilities & Docs Strip inside Modal */}
              <div style={{
                backgroundColor: '#F8FAFC',
                border: '1px solid #E7ECF3',
                borderRadius: '10px',
                padding: '12px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.76rem', fontWeight: 600, color: '#475569' }}>
                    {activeModalIntegration.description}
                  </span>
                  <a
                    href={activeModalIntegration.docsUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      fontSize: '0.76rem',
                      fontWeight: 600,
                      color: '#0E7490',
                      textDecoration: 'none',
                      whiteSpace: 'nowrap'
                    }}
                  >
                    <span>Official Docs</span>
                    <ExternalLink size={12} />
                  </a>
                </div>
                {activeModalIntegration.features.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 14px', paddingTop: '6px', borderTop: '1px solid #E7ECF3' }}>
                    {activeModalIntegration.features.slice(0, 3).map((feat, fIdx) => (
                      <span key={fIdx} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '0.73rem', color: '#64748B' }}>
                        <Check size={12} style={{ color: '#0E7490', flexShrink: 0 }} />
                        <span>{feat}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Dynamic Form Fields for this specific integration */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                {activeModalIntegration.configFields.map(field => {
                  const currentIntegrationVals = integrationFormValues[activeModalIntegration.id] || {};
                  const rawVal = currentIntegrationVals[field.key];
                  const fieldVal = (rawVal !== undefined && rawVal !== null && rawVal !== '')
                    ? rawVal 
                    : (field.defaultValue !== undefined && field.defaultValue !== null ? field.defaultValue : '');

                  const isPasswordType = field.type === 'password';
                  const showPass = showPasswordFields[`${activeModalIntegration.id}_${field.key}`] || false;

                  let inlineError = '';
                  const err = validateField(activeModalIntegration.id, field.key, fieldVal);
                  if (err) {
                    const hasVal = typeof fieldVal === 'string' ? fieldVal.trim().length > 0 : Boolean(fieldVal);
                    if (hasVal || touchedFields[`${activeModalIntegration.id}_${field.key}`]) {
                      inlineError = err;
                    }
                  }

                  return (
                    <div key={field.key}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '5px' }}>
                        <label style={{ fontSize: '0.8rem', fontWeight: 700, color: '#334155' }}>
                          {field.label}
                        </label>
                        {activeModalIntegration.id === 'gemini_ai' && field.key === 'apiKey' && (connectionStatuses['gemini_ai'] === 'connected' || Boolean(geminiKey)) && (
                          <span style={{
                            fontSize: '0.72rem',
                            color: '#15803D',
                            backgroundColor: '#DCFCE7',
                            border: '1px solid #BBF7D0',
                            borderRadius: '6px',
                            padding: '2px 8px',
                            fontWeight: 650,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}>
                            ✓ Configured & Active in PostgreSQL
                          </span>
                        )}
                        {activeModalIntegration.id === 'whatsapp' && field.key === 'webhookSecret' && (
                          <button
                            type="button"
                            onClick={() => {
                              const array = new Uint8Array(16);
                              window.crypto.getRandomValues(array);
                              const randomHex = Array.from(array, byte => byte.toString(16).padStart(2, '0')).join('');
                              const generatedToken = `businz_wa_${randomHex}`;
                              handleFieldChange('whatsapp', 'webhookSecret', generatedToken);
                              triggerToast('Generated secure random webhook verification token', 'info');
                            }}
                            style={{
                              fontSize: '0.72rem',
                              color: '#0E7490',
                              background: '#ECFEFF',
                              border: '1px solid #CFFAFE',
                              borderRadius: '6px',
                              padding: '2px 8px',
                              cursor: 'pointer',
                              fontWeight: 650,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px'
                            }}
                            title="Generate a cryptographically secure random verification token"
                          >
                            <Key size={11} /> Generate Token
                          </button>
                        )}
                        {activeModalIntegration.id === 'google_workspace' && field.key === 'smtpHost' && (
                          <button
                            type="button"
                            onClick={() => handleFieldChange('google_workspace', 'smtpHost', 'smtp.gmail.com')}
                            style={{
                              fontSize: '0.72rem',
                              color: '#0E7490',
                              background: '#ECFEFF',
                              border: '1px solid #CFFAFE',
                              borderRadius: '6px',
                              padding: '2px 8px',
                              cursor: 'pointer',
                              fontWeight: 650
                            }}
                            title="Auto-fill default Google SMTP host"
                          >
                            Use smtp.gmail.com
                          </button>
                        )}
                        {activeModalIntegration.id === 'google_workspace' && field.key === 'appPassword' && (connectionStatuses['google_workspace'] === 'connected' || Boolean(integrationFormValues['google_workspace']?.hasSavedPassword)) && (
                          <span style={{
                            fontSize: '0.72rem',
                            color: connectionStatuses['google_workspace'] === 'connected' ? '#15803D' : '#0E7490',
                            backgroundColor: connectionStatuses['google_workspace'] === 'connected' ? '#DCFCE7' : '#ECFEFF',
                            border: `1px solid ${connectionStatuses['google_workspace'] === 'connected' ? '#BBF7D0' : '#CFFAFE'}`,
                            borderRadius: '6px',
                            padding: '2px 8px',
                            fontWeight: 650,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}>
                            {connectionStatuses['google_workspace'] === 'connected'
                              ? '✓ Connected & Persisted in PostgreSQL'
                              : '✓ Saved in PostgreSQL (Disconnected)'}
                          </span>
                        )}
                        {activeModalIntegration.id === 'google_workspace' && field.key === 'smtpPort' && (
                          <button
                            type="button"
                            onClick={() => handleFieldChange('google_workspace', 'smtpPort', '587')}
                            style={{
                              fontSize: '0.72rem',
                              color: '#0E7490',
                              background: '#ECFEFF',
                              border: '1px solid #CFFAFE',
                              borderRadius: '6px',
                              padding: '2px 8px',
                              cursor: 'pointer',
                              fontWeight: 650
                            }}
                            title="Auto-fill default TLS port"
                          >
                            Use 587
                          </button>
                        )}
                      </div>

                      {field.type === 'select' ? (
                        <select
                          name={`cfg_${activeModalIntegration.id}_${field.key}`}
                          id={`cfg_${activeModalIntegration.id}_${field.key}`}
                          value={fieldVal || (activeModalIntegration.id === 'gemini_ai' ? 'gemini-3.5-flash-lite' : (field.options?.[0]?.value || ''))}
                          onChange={e => handleFieldChange(activeModalIntegration.id, field.key, e.target.value)}
                          style={{
                            width: '100%',
                            padding: '9px 12px',
                            borderRadius: '10px',
                            border: '1px solid #CBD5E1',
                            fontSize: '0.84rem',
                            color: '#1E293B',
                            backgroundColor: '#FFFFFF',
                            outline: 'none'
                          }}
                        >
                          {(activeModalIntegration.id === 'gemini_ai' && field.key === 'model' && availableGeminiModels.length > 0) ? (
                            availableGeminiModels.map(m => (
                              <option key={m.name} value={m.name}>
                                {m.displayName || m.name} ({m.name})
                              </option>
                            ))
                          ) : (activeModalIntegration.id === 'gemini_ai' && field.key === 'ocrModel') ? (
                            (field.options && field.options.length > 0 ? field.options : [
                              { label: 'Gemini 3.5 Flash Lite (Fast & Recommended)', value: 'gemini-3.5-flash-lite' },
                              { label: 'Gemini 3.8 Flash', value: 'gemini-3.8-flash' }
                            ]).map(opt => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))
                          ) : (
                            field.options?.map(opt => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))
                          )}
                        </select>
                      ) : isPasswordType ? (
                        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                          <input
                            type={showPass ? 'text' : 'password'}
                            name={`cfg_${activeModalIntegration.id}_${field.key}`}
                            id={`cfg_${activeModalIntegration.id}_${field.key}`}
                            autoComplete="new-password"
                            data-lpignore="true"
                            data-1p-ignore="true"
                            inputMode={field.inputMode}
                            pattern={field.pattern}
                            placeholder={field.placeholder}
                            value={fieldVal ?? ''}
                            onBlur={() => setTouchedFields(prev => ({ ...prev, [`${activeModalIntegration.id}_${field.key}`]: true }))}
                            onChange={e => handleFieldChange(activeModalIntegration.id, field.key, e.target.value)}
                            style={{
                              width: '100%',
                              padding: '9px 36px 9px 12px',
                              borderRadius: '10px',
                              border: inlineError ? '1.5px solid #EF4444' : '1px solid #CBD5E1',
                              backgroundColor: inlineError ? '#FEF2F2' : '#FFFFFF',
                              fontSize: '0.84rem',
                              color: '#1E293B',
                              outline: 'none'
                            }}
                          />
                          <button
                            type="button"
                            onClick={() => setShowPasswordFields(prev => ({
                              ...prev,
                              [`${activeModalIntegration.id}_${field.key}`]: !showPass
                            }))}
                            style={{
                              position: 'absolute',
                              right: '10px',
                              background: 'none',
                              border: 'none',
                              cursor: 'pointer',
                              color: '#64748B',
                              display: 'flex',
                              alignItems: 'center',
                              padding: 0
                            }}
                            title={showPass ? 'Hide Secret' : 'Reveal Secret'}
                          >
                            {showPass ? <EyeOff size={16} /> : <Eye size={16} />}
                          </button>
                        </div>
                      ) : (
                        <input
                          type={field.type}
                          name={`cfg_${activeModalIntegration.id}_${field.key}`}
                          id={`cfg_${activeModalIntegration.id}_${field.key}`}
                          autoComplete="off"
                          data-lpignore="true"
                          data-1p-ignore="true"
                          inputMode={field.inputMode}
                          pattern={field.pattern}
                          placeholder={field.placeholder}
                          value={fieldVal ?? ''}
                          onBlur={() => setTouchedFields(prev => ({ ...prev, [`${activeModalIntegration.id}_${field.key}`]: true }))}
                          onChange={e => handleFieldChange(activeModalIntegration.id, field.key, e.target.value)}
                          style={{
                            width: '100%',
                            padding: '9px 12px',
                            borderRadius: '10px',
                            border: inlineError ? '1.5px solid #EF4444' : '1px solid #CBD5E1',
                            backgroundColor: inlineError ? '#FEF2F2' : '#FFFFFF',
                            fontSize: '0.84rem',
                            color: '#1E293B',
                            outline: 'none'
                          }}
                        />
                      )}

                      {inlineError && (
                        <div 
                          id={`err_${activeModalIntegration.id}_${field.key}`}
                          role="alert"
                          style={{
                            fontSize: '0.74rem',
                            color: '#DC2626',
                            marginTop: '5px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '5px',
                            fontWeight: 650
                          }}
                        >
                          <AlertTriangle size={13} style={{ flexShrink: 0 }} />
                          <span>{inlineError}</span>
                        </div>
                      )}

                      {field.helperText && (
                        <div style={{ fontSize: '0.72rem', color: inlineError ? '#64748B' : '#94A3B8', marginTop: '4px' }}>
                          {field.helperText}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Test Connection Live Result Alert */}
              {testResult && (
                <div style={{
                  padding: '10px 14px',
                  borderRadius: '10px',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  backgroundColor: testResult.success ? '#DCFCE7' : '#FEE2E2',
                  color: testResult.success ? '#15803D' : '#DC2626',
                  border: `1px solid ${testResult.success ? '#BBF7D0' : '#FECACA'}`
                }}>
                  {testResult.success ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
                  <span>{testResult.message}</span>
                </div>
              )}

              {/* Modal Actions Footer */}
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                borderTop: '1px solid #E2E8F0',
                paddingTop: '16px',
                marginTop: '8px',
                flexWrap: 'wrap',
                gap: '10px'
              }}>
                {/* Test Connection & Persistent Disconnect Buttons */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                {(() => {
                  const formErrors = getFormErrors(activeModalIntegration.id);
                  const isFormInvalid = Object.keys(formErrors).length > 0;
                  const isDisabled = isTestingConnection || isFormInvalid;
                  return (
                    <button
                      type="button"
                      onClick={handleTestConnection}
                      disabled={isDisabled}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '8px 16px',
                        borderRadius: '10px',
                        border: '1px solid #CBD5E1',
                        backgroundColor: isFormInvalid ? '#F1F5F9' : '#FFFFFF',
                        color: isFormInvalid ? '#94A3B8' : '#334155',
                        fontSize: '0.82rem',
                        fontWeight: 700,
                        cursor: isDisabled ? 'not-allowed' : 'pointer',
                        opacity: isFormInvalid ? 0.6 : 1
                      }}
                      title={isFormInvalid ? `Please resolve invalid field values before testing: ${Object.values(formErrors)[0]}` : undefined}
                    >
                      <RefreshCw size={13} className={isTestingConnection ? 'animate-spin' : ''} />
                      <span>{isTestingConnection ? 'Testing Connection...' : 'Test Connection'}</span>
                    </button>
                  );
                })()}
                {activeModalIntegration.id === 'google_workspace' && connectionStatuses['google_workspace'] === 'connected' && (
                  <button
                    type="button"
                    onClick={handleDisconnectGoogleWorkspace}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '8px 14px',
                      borderRadius: '10px',
                      border: '1px solid #FECACA',
                      backgroundColor: '#FEF2F2',
                      color: '#DC2626',
                      fontSize: '0.82rem',
                      fontWeight: 650,
                      cursor: 'pointer'
                    }}
                  >
                    <XCircle size={13} />
                    <span>Disconnect</span>
                  </button>
                )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <button
                    type="button"
                    onClick={() => {
                      if (!activeModalIntegration) return;
                      const confirmed = window.confirm(
                        `Are you sure you want to clear the form fields for ${activeModalIntegration.name}? Stored server credentials will not be deleted until you deliberately save the empty configuration.`
                      );
                      if (!confirmed) return;

                      if (activeModalIntegration.id === 'google_workspace') {
                        setIntegrationFormValues(prev => ({
                          ...prev,
                          google_workspace: {
                            smtpHost: 'smtp.gmail.com',
                            smtpPort: '587',
                            senderEmail: '',
                            appPassword: '',
                            syncGoogleCalendar: false
                          }
                        }));
                      } else {
                        setIntegrationFormValues(prev => ({
                          ...prev,
                          [activeModalIntegration.id]: {}
                        }));
                      }
                      triggerToast(`Cleared form fields for ${activeModalIntegration.name}`, 'info');
                    }}
                    style={{
                      padding: '8px 14px',
                      borderRadius: '10px',
                      border: '1px solid #FECACA',
                      backgroundColor: '#FEF2F2',
                      color: '#DC2626',
                      fontSize: '0.82rem',
                      fontWeight: 650,
                      cursor: 'pointer'
                    }}
                  >
                    Clear Fields
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveModalIntegration(null)}
                    style={{
                      padding: '8px 16px',
                      borderRadius: '10px',
                      border: '1px solid #E2E8F0',
                      backgroundColor: '#F8FAFC',
                      color: '#475569',
                      fontSize: '0.82rem',
                      fontWeight: 650,
                      cursor: 'pointer'
                    }}
                  >
                    Cancel
                  </button>

                  <button
                    type="submit"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '8px 20px',
                      borderRadius: '10px',
                      border: 'none',
                      backgroundColor: '#0E7490',
                      color: '#FFFFFF',
                      fontSize: '0.82rem',
                      fontWeight: 750,
                      cursor: 'pointer',
                      boxShadow: '0 2px 6px rgba(14, 116, 144, 0.2)'
                    }}
                  >
                    <Save size={14} />
                    <span>Save Configuration</span>
                  </button>
                </div>
              </div>
            </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default IntegrationsSettings;
