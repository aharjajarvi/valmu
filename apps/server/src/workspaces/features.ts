// Feature toggles (task T-007, spec § 3.1 "Features per workspace"). The optional features are
// declared once in packages/schema/src/features.ts. A feature task registers its routes with
// `featureRoutes`, which mounts them under `/api/w/:workspaceId/<feature>/` behind `requireFeature`:
// while the feature is disabled in the workspace, every one of its routes answers 403
// `feature-disabled`. Disabling changes only the settings row; the feature's rows stay.
import type { FeatureKey } from '@valmu/schema';
import { Hono, type MiddlewareHandler } from 'hono';
import { ApiError } from '../api/errors.ts';
import { WORKSPACE_ROUTE_PREFIX } from './routing.ts';
import { enabledFeatures } from './settings.ts';

/** Refuses the request (403 `feature-disabled`) when `feature` is off in the request's workspace. */
export function requireFeature(feature: FeatureKey): MiddlewareHandler {
  return async (c, next) => {
    if (!enabledFeatures(c.get('workspace').db).includes(feature)) {
      throw new ApiError('feature-disabled', `the feature ${feature} is disabled in this workspace`, { feature });
    }
    await next();
  };
}

/** The path prefix of a feature's routes: `/api/w/:workspaceId/<feature>`. */
export function featurePath(feature: FeatureKey): string {
  return `${WORKSPACE_ROUTE_PREFIX}/${feature}`;
}

/**
 * Registers a feature's routes. `register` receives a router whose paths are relative to
 * `/api/w/:workspaceId/<feature>`; every route on it passes the membership check, then the
 * feature check. Example (a feature task):
 *
 *   featureRoutes(app, 'ideas', (r) => {
 *     r.get('/items', (c) => c.json(listIdeas(c.get('workspace').db)));
 *     r.post('/items', async (c) => c.json(createIdea(writeContext(c), await parseBody(c, CreateIdea)), 201));
 *   });
 */
export function featureRoutes(app: Hono, feature: FeatureKey, register: (router: Hono) => void, prefix = featurePath(feature)): void {
  app.use(`${prefix}/*`, requireFeature(feature));
  const router = new Hono();
  register(router);
  app.route(prefix, router);
}
