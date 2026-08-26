import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { getDb } from '../db/client';
import {
  createUserWithOnboarding,
  isValidWeightKg,
  normalizeIsoDate,
} from '../services/userOnboarding';

export const authRouter = Router();

const jwtSecret = () => process.env.JWT_SECRET || 'dev-secret';

authRouter.post('/register', (req, res) => {
  const { username, password, displayName, onboardingWeightKg, onboardingDate } = req.body as {
    username?: string;
    password?: string;
    displayName?: string;
    onboardingWeightKg?: unknown;
    onboardingDate?: unknown;
  };

  if (!username?.trim() || !password?.trim()) {
    res.status(400).json({ error: 'Username and password required' });
    return;
  }
  if (username.trim().length > 40) {
    res.status(400).json({ error: 'Username too long (max 40 characters)' });
    return;
  }
  if (password.length < 4) {
    res.status(400).json({ error: 'Password must be at least 4 characters' });
    return;
  }
  if (onboardingWeightKg !== undefined && !isValidWeightKg(onboardingWeightKg)) {
    res.status(400).json({ error: 'onboardingWeightKg must be a number between 0 and 500' });
    return;
  }
  if (onboardingDate !== undefined) {
    if (typeof onboardingDate !== 'string' || !normalizeIsoDate(onboardingDate)) {
      res.status(400).json({ error: 'onboardingDate must be an ISO 8601 date' });
      return;
    }
  }

  const db = getDb();
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username.trim());
  if (existing) {
    res.status(409).json({ error: 'Username already taken' });
    return;
  }

  const hash = bcrypt.hashSync(password, 12);
  const name = (displayName || username).trim();

  const userId = createUserWithOnboarding({
    username: username.trim(),
    displayName: name,
    passwordHash: hash,
    onboardingWeightKg: onboardingWeightKg as number | undefined,
    onboardingDate: onboardingDate as string | undefined,
  });

  const token = jwt.sign({ userId, username: username.trim() }, jwtSecret(), { expiresIn: '7d' });
  res.json({ token, user: { username: username.trim(), displayName: name } });
});

authRouter.post('/login', (req, res) => {
  const { username, password } = req.body as { username?: string; password?: string };

  if (!username?.trim() || !password?.trim()) {
    res.status(400).json({ error: 'Username and password required' });
    return;
  }

  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username.trim()) as
    | { id: number; username: string; display_name: string; password_hash: string }
    | undefined;

  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    res.status(401).json({ error: 'Invalid username or password' });
    return;
  }

  const token = jwt.sign({ userId: user.id, username: user.username }, jwtSecret(), {
    expiresIn: '7d',
  });
  res.json({ token, user: { username: user.username, displayName: user.display_name } });
});
