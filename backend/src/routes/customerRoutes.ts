import { Router } from 'express';
import { customerController } from '../controllers/customerController.js';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { requireActiveSubscription, requireModuleEntitlement } from '../middleware/tenantContext.js';
import { requirePermission } from '../middleware/rbacMiddleware.js';
import { ocrRateLimiter } from '../middleware/rateLimiter.js';

export const customerRouter = Router();

// Protect all customer routes (including OCR scan) with authentication, subscription & module entitlement
customerRouter.use(authenticateToken);
customerRouter.use(requireActiveSubscription());
customerRouter.use(requireModuleEntitlement('customer_data'));

// OCR Visiting Card Scan endpoint (authenticated, role-authorized, and rate-limited)
customerRouter.post(
  '/ocr-scan',
  ocrRateLimiter,
  requirePermission('customer_data', 'create'),
  customerController.scanCardOcr.bind(customerController)
);

// Duplicate check endpoint
customerRouter.get(
  '/check-duplicate',
  requirePermission('customer_data', 'view'),
  customerController.checkDuplicate.bind(customerController)
);

// Record WhatsApp Consent Audit
customerRouter.post(
  '/consent',
  requirePermission('customer_data', 'create'),
  customerController.recordConsent.bind(customerController)
);

// List Customers (Search, Filter, Paginate)
customerRouter.get(
  '/',
  requirePermission('customer_data', 'view'),
  customerController.getCustomers.bind(customerController)
);

// Bulk Delete Customers (must be registered before /:id)
customerRouter.post(
  '/bulk-delete',
  requirePermission('customer_data', 'view'),
  customerController.bulkDeleteCustomers.bind(customerController)
);

// Get Single Customer Details
customerRouter.get(
  '/:id',
  requirePermission('customer_data', 'view'),
  customerController.getCustomerById.bind(customerController)
);

// Delete Single Customer
customerRouter.delete(
  '/:id',
  requirePermission('customer_data', 'view'),
  customerController.deleteCustomer.bind(customerController)
);

// Save / Add Customer
customerRouter.post(
  '/',
  requirePermission('customer_data', 'create'),
  customerController.saveCustomer.bind(customerController)
);
