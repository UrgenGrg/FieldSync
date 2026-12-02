import type { NextFunction, Request, Response } from "express";

export interface ActorContext {
  actorId?: string;
  role?: "enumerator" | "supervisor";
}

declare global {
  namespace Express {
    interface Request {
      actor?: ActorContext;
    }
  }
}

/**
 * Lightweight N1 auth middleware seam.
 *
 * For the N1 prototype, callers identify themselves via request payloads and
 * query parameters (`enumerator_id`, `reviewer_id`), with optional `x-actor-id`
 * and `x-actor-role` headers captured here. Swap this middleware for Supabase
 * JWT verification after N1 without changing route or repository contracts.
 */
export function attachActorContext(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  const actorIdHeader = req.header("x-actor-id")?.trim();
  const roleHeader = req.header("x-actor-role")?.trim();

  req.actor = {
    ...(actorIdHeader ? { actorId: actorIdHeader } : {}),
    ...(roleHeader === "enumerator" || roleHeader === "supervisor"
      ? { role: roleHeader }
      : {}),
  };

  next();
}
