import { createApiHandler } from '../api/router.js';
import { routesFor } from '../api/routes.js';

/** Member roles and the audit log (admin only). The only function allowed to change Cognito groups. */
export const handler = createApiHandler(routesFor('admin'));
