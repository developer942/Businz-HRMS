import { Router } from 'express';
import { authenticateToken } from '../middleware/authMiddleware.js';
import {
  requireActiveSubscription,
  requireModuleEntitlement,
} from '../middleware/tenantContext.js';
import { biometricSyncBatchRateLimiter } from '../middleware/rateLimiter.js';
import {
  applyAutoMatchBiometricMappings,
  generateBiometricSyncKey,
  getBiometricSyncOverview,
  ingestBiometricPunchesBatch,
  listBiometricMappings,
  listBiometricRawPunches,
  listBiometricSourceReviews,
  pingBiometricSync,
  previewAutoMatchBiometricMappings,
  reprocessUnmatchedBiometricPunches,
  resolveBiometricSourceReview,
  revokeBiometricSyncKey,
  updateBiometricSyncSettings,
  upsertBiometricMapping,
} from '../controllers/biometricSyncController.js';

import {
  clearAdmsDeviceWarnings,
  deleteAdmsDevice,
  listAdmsDevices,
  registerAdmsDevice,
  updateAdmsDevice,
} from '../controllers/biometricAdmsController.js';

export const biometricSyncRouter = Router();

// ----------------------------------------------------------------------------
// 1. Office PC Sync Agent Routes (Secret-Key Auth ONLY — NO JWT)
//    Strictly rate-limited per key hash; company derived ONLY from key lookup.
// ----------------------------------------------------------------------------
biometricSyncRouter.post('/ping', biometricSyncBatchRateLimiter, pingBiometricSync);
biometricSyncRouter.post('/punches', biometricSyncBatchRateLimiter, ingestBiometricPunchesBatch);

// ----------------------------------------------------------------------------
// 2. HR / CEO Admin Management Routes (Existing JWT + Active Subscription)
// ----------------------------------------------------------------------------
biometricSyncRouter.use(authenticateToken);
biometricSyncRouter.use(requireActiveSubscription());
biometricSyncRouter.use(requireModuleEntitlement('biometric_adms'));

biometricSyncRouter.get('/overview', getBiometricSyncOverview);
biometricSyncRouter.patch('/settings', updateBiometricSyncSettings);
biometricSyncRouter.post('/keys/generate', generateBiometricSyncKey);
biometricSyncRouter.post('/keys/revoke', revokeBiometricSyncKey);
biometricSyncRouter.get('/mappings', listBiometricMappings);
biometricSyncRouter.get('/mappings/auto-match-preview', previewAutoMatchBiometricMappings);
biometricSyncRouter.post('/mappings/auto-match-apply', applyAutoMatchBiometricMappings);
biometricSyncRouter.put('/mappings/:employeeId', upsertBiometricMapping);
biometricSyncRouter.post('/reprocess-unmatched', reprocessUnmatchedBiometricPunches);
biometricSyncRouter.get('/punches', listBiometricRawPunches);
biometricSyncRouter.get('/reviews', listBiometricSourceReviews);
biometricSyncRouter.post('/reviews/:reviewId/resolve', resolveBiometricSourceReview);

// ADMS Registered Devices Management (HR / CEO)
biometricSyncRouter.get('/adms/devices', listAdmsDevices);
biometricSyncRouter.post('/adms/devices', registerAdmsDevice);
biometricSyncRouter.put('/adms/devices/:deviceId', updateAdmsDevice);
biometricSyncRouter.delete('/adms/devices/:deviceId', deleteAdmsDevice);
biometricSyncRouter.post('/adms/devices/:deviceId/clear-warnings', clearAdmsDeviceWarnings);
