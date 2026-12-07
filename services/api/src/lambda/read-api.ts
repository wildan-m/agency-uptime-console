import { createApiHandler } from '../api/router.js';
import { routesFor } from '../api/routes.js';

/** GET routes: dashboards, check detail, series, alert state and history. Read-only IAM role. */
export const handler = createApiHandler(routesFor('read'));
