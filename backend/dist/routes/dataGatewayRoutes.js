import { Router } from 'express';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { requireActiveSubscription, requireTenantContext } from '../middleware/tenantContext.js';
import { proxyDataGatewayRequest } from '../controllers/dataGatewayController.js';
export const dataGatewayRouter = Router();
dataGatewayRouter.use(authenticateToken);
dataGatewayRouter.use(requireTenantContext);
dataGatewayRouter.use(requireActiveSubscription());
dataGatewayRouter.post('/proxy', proxyDataGatewayRequest);
//# sourceMappingURL=dataGatewayRoutes.js.map