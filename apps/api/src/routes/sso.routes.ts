import { Router, type Router as RouterType } from 'express';

import * as ssoController from '../controllers/sso.controller.js';
import {
  ssoBackchannelRateLimit,
  ssoCallbackRateLimit,
  ssoStartRateLimit,
} from '../middleware/rateLimit.middleware.js';

const router: RouterType = Router();

router.get('/providers', ssoController.getProviders);
router.get('/sso/:provider/start', ssoStartRateLimit, ssoController.start);
router.get('/sso/:provider/callback', ssoCallbackRateLimit, ssoController.callback);
router.post(
  '/sso/:provider/backchannel-logout',
  ssoBackchannelRateLimit,
  ssoController.backchannelLogout,
);

export default router;
