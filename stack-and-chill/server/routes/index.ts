import type { Router } from "../http/router";
import type { ScanEnv } from "../services/diagnostics";
import { registerAuthRoutes } from "./auth";
import { registerSocialRoutes } from "./social";
import { registerAdminRoutes } from "./admin";

export interface RouteDeps { selfScanEnv: () => ScanEnv }

export function registerRoutes(r: Router, deps: RouteDeps) {
  registerAuthRoutes(r);
  registerSocialRoutes(r);
  registerAdminRoutes(r, deps);
}
