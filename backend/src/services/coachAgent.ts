import fs from 'fs';
import path from 'path';
import { ChatOpenAI } from '@langchain/openai';
import { createReactAgent } from '@langchain/langgraph/prebuilt';
import { HumanMessage, AIMessage, BaseMessage } from '@langchain/core/messages';
import { buildTools } from './agentTools';
import { UserProfile, WorkoutSession, WorkoutProgram } from '../types';

const MODEL = 'gpt-5-nano';
const MAX_TURNS = 12;
const RECURSION_LIMIT = 8;

let _systemPrompt: string | null = null;
function loadSystemPrompt(): string {
  if (_systemPrompt) return _systemPrompt;
  _systemPrompt = fs.readFileSync(
    path.resolve(__dirname, '../prompts/agent_prompt.txt'),
    'utf-8',
  );
  return _systemPrompt;
}

export interface InvokeArgs {
  userId: number;
  message: string;
  history: Array<{ role: string; text: string }>;
  profile?: UserProfile;
  sessions?: WorkoutSession[];
}

export interface InvokeResult {
  reply: string;
  savedProgram?: WorkoutProgram;
  sources: string[];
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

  // Snapshot context (lightweight) — fresh data is still fetched via tools
  const historyContext = (args.sessions || [])
    .slice(0, 5)
    .map((s, i) => {
      const date = new Date(s.date).toLocaleDateString();
      const list = s.exercises?.length
        ? s.exercises.map((e) => `- ${e.name}: ${e.reps} reps`).join('\n')
        : '- (none)';
      return `#${i + 1} ${date}\n${list}`;
    })
    .join('\n\n');

  const profileBlock = args.profile
    ? `User snapshot — name: ${args.profile.displayName}, age: ${args.profile.age || '?'}, weight: ${args.profile.weight || '?'}, fitness: ${args.profile.fitnessLevel || '?'}, medical: ${args.profile.medicalIssues || 'None'}, goals: ${args.profile.goals || '?'}.`
    : 'No profile snapshot — call get_user_profile.';

  const seed = `${profileBlock}\n\nRecent sessions:\n${historyContext || '(none)'}\n\nThe above is a stale snapshot — for current data call your read tools.`;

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
      { recursionLimit: RECURSION_LIMIT },
    )) as { messages: BaseMessage[] };

    const final = result.messages[result.messages.length - 1];
    reply = extractText(final) || "I didn't get a response. Try again.";
  } catch (err) {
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

  return {
    reply,
    savedProgram: getSavedProgram(),
    sources: [],
  };
}
