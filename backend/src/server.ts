import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import { authRouter } from './routes/auth';
import { profileRouter } from './routes/profile';
import { sessionsRouter } from './routes/sessions';
import { aiRouter } from './routes/ai';
import { checkinsRouter } from './routes/checkins';
import { chatHistoryRouter } from './routes/chat';
import { weightRouter } from './routes/weight';
import { analyticsRouter } from './routes/analytics';
import { nutritionRouter } from './routes/nutrition';
import { programsRouter } from './routes/programs';
import { errorHandler } from './middleware/errorHandler';
import { initDb } from './db/client';
import { startTelegramBot } from './services/telegram';
import { startProactiveService } from './services/proactive';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors({ origin: 'http://localhost:3000' }));
app.use(express.json());

initDb();
const bot = startTelegramBot();
if (bot) startProactiveService(bot);

app.use('/api/auth', authRouter);
app.use('/api/profile', profileRouter);
app.use('/api/sessions', sessionsRouter);
app.use('/api/ai', aiRouter);
app.use('/api/checkins', checkinsRouter);
app.use('/api/chat', chatHistoryRouter);
app.use('/api/weight', weightRouter);
app.use('/api/analytics', analyticsRouter);
app.use('/api/nutrition', nutritionRouter);
app.use('/api/programs', programsRouter);

app.use(errorHandler);

app.listen(PORT, () => {
  console.log(`Backend running on http://localhost:${PORT}`);
});
