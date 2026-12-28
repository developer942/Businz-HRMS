import { Router } from 'express';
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

biometricAdmsPushRouter.get(['/cdata', '/cdata.aspx'], handleAdmsCdataGet);
biometricAdmsPushRouter.post(['/cdata', '/cdata.aspx'], handleAdmsCdataPost);

biometricAdmsPushRouter.get(['/getrequest', '/getrequest.aspx'], handleAdmsGetRequest);
biometricAdmsPushRouter.post(['/devicecmd', '/devicecmd.aspx'], handleAdmsDeviceCmd);
