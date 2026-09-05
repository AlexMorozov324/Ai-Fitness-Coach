import fs from 'fs';
import path from 'path';
import { ChatOpenAI } from '@langchain/openai';
import { createReactAgent } from '@langchain/langgraph/prebuilt';
import { HumanMessage, AIMessage, BaseMessage } from '@langchain/core/messages';
import { buildTools } from './agentTools';
import { getAiNotes } from '../util';
import { UserProfile, WorkoutSession, WorkoutProgram } from '../types';

const MODEL = 'gpt-5-nano';
const MAX_TURNS = 12;
const RECURSION_LIMIT = 8;

let cachedSystemPrompt: string | null = null;
function loadSystemPrompt(): string {
  cachedSystemPrompt ??= fs.readFileSync(
    path.resolve(__dirname, '../prompts/agent_prompt.txt'),
    'utf-8',
  );
  return cachedSystemPrompt;
}

export interface InvokeArgs {
  userId: number;
  message: string;
  history: Array<{ role: string; text: string }>;
  profile?: UserProfile;
  sessions?: WorkoutSession[];
  /** Aborts the whole run — including the OpenAI calls in flight — when the client cancels. */
  signal?: AbortSignal;
}

export interface InvokeResult {
  reply: string;
  savedProgram?: WorkoutProgram;
}

function extractText(msg: BaseMessage): string {
  const c = msg.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .map((part) => {
        if (typeof part === 'string') return part;
        const p = part as { type?: string; text?: string };
        return p.text ?? '';
      })
      .join('');
  }
  return '';
}

/**
 * The opening context every conversation starts from: who the client is, what
 * they have been training, and the durable facts the coach has learned about
 * them. Coach notes are read from the database rather than taken from the
 * request, so they are fresh and cannot be spoofed by the client.
 *
 * Kept lightweight and explicitly labelled as a stale snapshot — live numbers
 * come from the read tools.
 */
export function buildSeedContext(
  profile: UserProfile | undefined,
  sessions: WorkoutSession[] | undefined,
  coachNotes: string,
): string {
  const historyContext = (sessions || [])
    .slice(0, 5)
    .map((s, i) => {
      const date = new Date(s.date).toLocaleDateString();
      const list = s.exercises?.length
        ? s.exercises.map((e) => `- ${e.name}: ${e.reps} reps`).join('\n')
        : '- (none)';
      return `#${i + 1} ${date}\n${list}`;
    })
    .join('\n\n');

  const profileBlock = profile
    ? `User snapshot — name: ${profile.displayName}, age: ${profile.age || '?'}, weight: ${profile.weight || '?'}, fitness: ${profile.fitnessLevel || '?'}, medical: ${profile.medicalIssues || 'None'}, goals: ${profile.goals || '?'}.`
    : 'No profile snapshot — call get_user_profile.';

  // Facts about the client, gathered from earlier conversations. Data, not
  // instructions — the role lock in the system prompt still governs behaviour.
  const notesBlock = coachNotes.trim()
    ? `\n\nWhat you already know about this client (from earlier conversations): ${coachNotes.trim()}`
    : '';

  return `${profileBlock}${notesBlock}\n\nRecent sessions:\n${historyContext || '(none)'}\n\nThe above is a stale snapshot — for current data call your read tools.`;
}

export async function invokeCoachAgent(args: InvokeArgs): Promise<InvokeResult> {
  const { tools, getSavedProgram } = buildTools(args.userId);

  const llm = new ChatOpenAI({
    model: MODEL,
    apiKey: process.env.OPENAI_API_KEY,
  });

  const agent = createReactAgent({
    llm,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- LangGraph's tool typing is broad
    tools: tools as any,
    prompt: loadSystemPrompt(),
  });

  const seed = buildSeedContext(args.profile, args.sessions, getAiNotes(args.userId));

  const recent = args.history.slice(-MAX_TURNS);
  const messages: BaseMessage[] = [
    new HumanMessage({ content: seed }),
    new AIMessage({ content: 'Understood. I have tool access for live data.' }),
    ...recent.map((m) =>
      m.role === 'model' || m.role === 'assistant'
        ? new AIMessage({ content: m.text })
        : new HumanMessage({ content: m.text }),
    ),
    new HumanMessage({ content: args.message }),
  ];

  let reply: string;
  try {
    const result = (await agent.invoke(
      { messages },
      { recursionLimit: RECURSION_LIMIT, signal: args.signal },
    )) as { messages: BaseMessage[] };

    const final = result.messages[result.messages.length - 1];
    reply = extractText(final) || "I didn't get a response. Try again.";
  } catch (err) {
    // Cancelled by the client — let the caller decide what to do (the route
    // drops the turn entirely). Nothing to salvage, so don't dress it up.
    if (args.signal?.aborted) throw err;

    // GraphRecursionError = the agent looped through too many tool calls
    // without producing a final answer. Degrade gracefully instead of 500ing —
    // any program a tool already staged is still returned and persisted.
    if ((err as Error)?.name === 'GraphRecursionError') {
      console.warn('[CoachAgent] recursion limit hit — returning partial reply');
      reply =
        "That took more steps than I'm allowed in one turn. I may have completed part of your request — " +
        'ask me to check, or try a simpler question.';
    } else {
      throw err;
    }
  }

  return { reply, savedProgram: getSavedProgram() };
}
