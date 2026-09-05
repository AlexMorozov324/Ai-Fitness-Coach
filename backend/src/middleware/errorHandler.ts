import { Request, Response, NextFunction } from 'express';

export function errorHandler(err: Error, _req: Request, res: Response, _next: NextFunction): void {
  // express.json() throws a SyntaxError with the raw body attached when the
  // client sends malformed JSON — that's a bad request, not a server fault.
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: 'Malformed JSON body' });
    return;
  }

  console.error(err);
  res.status(500).json({ error: err.message || 'Internal server error' });
}
