import { Response, NextFunction } from 'express';
import { AuthRequest } from './auth';

// Express 4 does not catch rejected promises from async route handlers —
// an uncaught rejection would crash the whole Node process. Every async
// route must be wrapped so errors flow into the shared errorHandler.
export function asyncHandler(
  fn: (req: AuthRequest, res: Response, next: NextFunction) => Promise<unknown>,
) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    fn(req, res, next).catch(next);
  };
}
