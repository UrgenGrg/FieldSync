import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { ApiError } from "../services/errors.js";

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof ApiError) {
    res.status(err.status).json(err.payload);
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      code: "VALIDATION_ERROR",
      status: 400,
      message: "Request validation failed.",
      details: err.issues,
    });
    return;
  }

  if (
    err instanceof SyntaxError &&
    "status" in err &&
    (err as SyntaxError & { status?: unknown }).status === 400
  ) {
    res.status(400).json({
      code: "INVALID_JSON",
      status: 400,
      message: "Malformed JSON request body.",
    });
    return;
  }

  console.error("[FieldSync API] Unhandled error:", err);
  res.status(500).json({
    code: "INTERNAL_SERVER_ERROR",
    status: 500,
    message: "An unexpected internal error occurred.",
  });
}
