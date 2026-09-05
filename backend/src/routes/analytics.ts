import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { computeAnalytics } from '../services/analytics';

export const analyticsRouter = Router();
analyticsRouter.use(authMiddleware);

analyticsRouter.get('/', (req: AuthRequest, res: Response) => {
  res.json(computeAnalytics(req.user!.userId, req.user!.username));
});
