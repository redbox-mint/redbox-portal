import { generationController } from '../controllers/MutationControllers';
import { generationLaunchRoutes } from '../mutationRoutes';
import type { ControllerComposition } from './registration';
import { coreRouteName, type ResolvedHttpRoute, type RouteBinding, type RouteComposition } from './routes';

/** Internal to one host. Never authorize from the route's target name alone. */
export class GenerationUploadOwner {
  private constructor(private readonly binding: RouteBinding) {}

  static select(routes: RouteComposition, controllers: ControllerComposition, privateRoutes: ReadonlySet<ResolvedHttpRoute>) {
    const source = generationLaunchRoutes.find(route => route.action === 'addDocument');
    if (!source) return;
    const targets = controllers.controllers.filter(entry => entry.declaration.name === source.controller);
    const [controller] = targets;
    if (targets.length !== 1 || controller?.provider !== 'core' ||
        controller.declaration !== generationController || controller.declaration.replaces) return;
    const selected = routes.bindings.filter(({ kind, method, route }) => {
      const target = route.declaration;
      return kind === 'action' && method === 'POST' && routes.routes.includes(route) && privateRoutes.has(route) &&
        route.provider === '@researchdatabox/redbox-core' && !route.replaced && !route.aliasOf &&
        !route.effectivePolicies.includes(false) && !target.replaces && target.api === source &&
        target.name === coreRouteName(source.method, source.path) && target.method === source.method &&
        target.path === source.path && target.controller === source.controller && target.action === source.action;
    });
    const [binding] = selected;
    return binding && selected.length === 1 ? new GenerationUploadOwner(binding) : undefined;
  }

  matches(config: unknown, url: string | undefined): boolean {
    return url === this.binding.path.url && !!config && typeof config === 'object' &&
      'redboxRoute' in config && config.redboxRoute === this.binding;
  }
}
