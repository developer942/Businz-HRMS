import { Router, type Request, type Response, type NextFunction } from 'express';
import {
  handleAdmsCdataGet,
  handleAdmsCdataPost,
  handleAdmsDeviceCmd,
  handleAdmsGetRequest,
} from '../controllers/biometricAdmsController.js';

/**
 * eSSL / ZKTeco ADMS Direct Push Receiver Router (mounted at /iclock).
 * Supports both bare paths (/cdata, /getrequest, /devicecmd) and .aspx aliases.
 * Uses streaming body handling directly inside controllers so non-attendance
 * uploads (templates/photos) are discarded cleanly regardless of size.
 */
export const biometricAdmsPushRouter = Router();

// Strictly metadata-only diagnostic tracing for non-production debugging (NEVER logs payloads/templates/photos)
biometricAdmsPushRouter.use((req: Request, res: Response, next: NextFunction) => {
  if (process.env.ADMS_DEBUG_LOG === 'true' && process.env.NODE_ENV !== 'production') {
    const start = Date.now();
    const safeUrl = req.originalUrl.replace(/(SN=)([^&]+)/i, (_m, p1, sn) => `${p1}***${String(sn).slice(-4)}`);
    const ct = req.headers['content-type'] || '-';
    const cl = req.headers['content-length'] || '-';
    const ua = req.headers['user-agent'] || '-';
    res.on('finish', () => {
      console.log(
        `[ADMS_TRACE] ${new Date().toISOString()} ${req.method} ${safeUrl} status=${res.statusCode} ct=${ct} cl=${cl} ua="${ua}" ms=${Date.now() - start}`
      );
    });
  }
  next();
});

biometricAdmsPushRouter.get(['/cdata', '/cdata.aspx'], handleAdmsCdataGet);
biometricAdmsPushRouter.post(['/cdata', '/cdata.aspx'], handleAdmsCdataPost);

biometricAdmsPushRouter.get(['/getrequest', '/getrequest.aspx'], handleAdmsGetRequest);
biometricAdmsPushRouter.post(['/devicecmd', '/devicecmd.aspx'], handleAdmsDeviceCmd);
