import { createApiHandler } from '../api/router.js';
import { routesFor } from '../api/routes.js';

/** Alert rule changes (operator and admin). May write rule and audit items only. */
export const handler = createApiHandler(routesFor('rules'));
