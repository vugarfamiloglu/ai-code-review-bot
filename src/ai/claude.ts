import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';
import { logger } from '../logger.js';

const client = new Anthropic({ apiKey: config.anthropic.apiKey });

export interface ClaudeCallResult {
  text: string;
  tokensInput: number;
  tokensOutput: number;
  durationMs: number;
  stopReason: string | null;
}

export async function callClaude(
  systemPrompt: string,
  userPrompt: string,
  options: { model?: string; maxTokens?: number } = {},
): Promise<ClaudeCallResult> {
  const model = options.model ?? config.anthropic.model;
  const maxTokens = options.maxTokens ?? config.anthropic.maxTokens;
  const started = Date.now();

  logger.debug({ model, systemBytes: systemPrompt.length, userBytes: userPrompt.length }, 'Calling Claude');

  const response = await client.messages.create({
    model,
    max_tokens: maxTokens,
    system: systemPrompt,
    messages: [{ role: 'user', content: userPrompt }],
  });

  const durationMs = Date.now() - started;
  const text = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n');

  logger.info(
    {
      model,
      durationMs,
      stopReason: response.stop_reason,
      tokensInput: response.usage.input_tokens,
      tokensOutput: response.usage.output_tokens,
    },
    'Claude responded',
  );

  return {
    text,
    tokensInput: response.usage.input_tokens,
    tokensOutput: response.usage.output_tokens,
    durationMs,
    stopReason: response.stop_reason,
  };
}
