import type { ModelCapabilities } from '../types';

interface IneligibleRule {
  pattern: RegExp;
  category: string;
}

const NON_CHAT_MODEL_RULES: IneligibleRule[] = [
  {
    pattern: /gliner|(?:-|_|\b)pii\b|entity[-_]?extract|token[-_]?classif/i,
    category: 'entity/PII extraction',
  },
  {
    pattern: /content[-_]?safety|safeguard|moderation|llama[-_]?guard|nemoguard|\bguard\b|shieldgemma|\bshield\b/i,
    category: 'safety/moderation classifier',
  },
  {
    pattern: /detector|calibration|decider|classifier|reward|steerlm|rerank|ranker|scorer/i,
    category: 'specialized classifier/detector',
  },
  {
    pattern:
      /nvclip|\bclip\b|embed|retriever|nemoretriever|(?:-|_|\b)parse\b|(?:-|_|\b)ocr\b|page-elements|table-structure|graphic-elements|deplot|kosmos|neva|paligemma|vila/i,
    category: 'embedding/document/vision utility',
  },
  {
    pattern: /riva-translate|(?:-|_|\b)translate(?:-|_|\b)/i,
    category: 'dedicated translation',
  },
  {
    pattern: /whisper|\btts\b|playai|orpheus|canopylabs|speech|audio|transcribe|canary|parakeet|\briva\b/i,
    category: 'speech/audio',
  },
  {
    pattern:
      /dall-e|sdxl|\bflux\b|stable-diffusion|cosmos|trellis|edify|corrdiff|fourcastnet|esmfold|alphafold|diffdock|molmim|bionemo|video-gen|image-gen/i,
    category: 'media/scientific generation',
  },
  {
    pattern: /starcoder|codellama-\d+b-python|codegeex2|santacoder|incoder|text-davinci|babbage-002|davinci-002/i,
    category: 'completion-only base',
  },
  {
    pattern: /:batch$/i,
    category: 'asynchronous batch API endpoint',
  },
];

/**
 * Returns a human-readable explanation if the given model ID is NOT a general-purpose
 * chat/coding LLM (e.g. PII extraction NIMs like fastino/gliner2-pii, CLIP embeddings,
 * content-safety classifiers, video detectors, completion-only StarCoder base models),
 * or `null` when the model is eligible for chat/coding completions.
 */
export function getIneligibleChatModelReason(modelId: string): string | null {
  const normalized = (modelId ?? '').trim();
  if (!normalized) {
    return 'empty model identifier';
  }
  for (const rule of NON_CHAT_MODEL_RULES) {
    if (rule.pattern.test(normalized)) {
      return `${rule.category} model (does not support standard chat/coding completions)`;
    }
  }
  return null;
}

/**
 * True when a model ID appears to be a chat/coding-capable LLM eligible for
 * automatic discovery, routing, and failover.
 */
export function isChatEligibleModelId(modelId: string): boolean {
  return getIneligibleChatModelReason(modelId) === null;
}

export interface InferredModelProfile {
  codingScore: number;
  toolReliability: number;
  capabilities: ModelCapabilities;
}

/**
 * Infers realistic coding/tool capability scores and flags for dynamically discovered
 * OpenAI-compatible models so flagship chat/coding models always outrank small or
 * generic endpoints during routing and automatic failover.
 */
export function inferDiscoveredModelProfile(
  modelId: string,
  contextLength?: number
): InferredModelProfile {
  const id = (modelId ?? '').trim().toLowerCase();

  const vision = /vision|4o|4\.1|claude|gemini|llava|(?:-|_|\/)vl(?:-|_|$)|scout|maverick|omni|pixtral/i.test(id);
  const reasoning =
    /(?:^|[-_/])(o1|o3|o4|r1)(?:$|[-_/])|reasoner|reasoning|thinking|qwen3|gpt-oss|kimi-k[23]|nemotron-3-ultra|nemotron-3\.5-super|step-5|glm-5|deepseek-r/i.test(
      id
    );
  const toolCalling = !/compound|gemma-2\b|starcoder/i.test(id);

  let codingScore = 78;
  let toolReliability = toolCalling ? 80 : 40;

  if (
    /claude-(?:sonnet-4|opus-4|3\.7)|gpt-5|gpt-4\.1\b|(?:-|_|\/|^)o3\b|(?:-|_|\/|^)o4|gemini-(?:2\.5-pro|4)|nemotron-3-ultra|mistral-large-4|kimi-k3|deepseek-(?:r1|v3)|qwen3-coder|step-5/i.test(
      id
    )
  ) {
    codingScore = 93;
    toolReliability = toolCalling ? 92 : 45;
  } else if (
    /nemotron-3\.5-super|mistral-large|kimi-k2|qwen-?2\.5-coder|qwen3|glm-5|llama-4|llama-3\.3-70b|gpt-4o\b|claude-3\.5|gemini-2\.5-flash|deepseek-coder|codestral|devstral/i.test(
      id
    )
  ) {
    codingScore = 88;
    toolReliability = toolCalling ? 88 : 45;
  } else if (
    /nemotron-3\.5-lightning|nemotron-3-nano-omni-30b|minimax-m3|gemma-3-27b|gemma-3-12b|llama-3\.1-70b|llama-3-70b|gpt-oss-120b|mixtral-8x22b|command-r-plus|laguna|inkling-2-small/i.test(
      id
    )
  ) {
    codingScore = 84;
    toolReliability = toolCalling ? 84 : 42;
  } else if (/bolt|e4b|(?:-|_|\b)(?:1b|2b|3b|4b)\b|mini|micro|nano|lite/i.test(id)) {
    codingScore = 72;
    toolReliability = toolCalling ? 74 : 38;
  } else if (/flash|small|(?:-|_|\b)(?:7b|8b|9b|12b|14b|20b)\b|mixtral|phi-4/i.test(id)) {
    codingScore = 79;
    toolReliability = toolCalling ? 81 : 40;
  }

  // Slight tie-breaker bonus for larger parameter counts encoded in model ID (e.g. 550b > 120b > 30b > 12b)
  const paramMatch = /(\d{2,4})b\b/i.exec(id);
  if (paramMatch) {
    const billions = Number(paramMatch[1]);
    if (billions >= 400) codingScore = Math.min(96, codingScore + 2);
    else if (billions >= 100) codingScore = Math.min(95, codingScore + 1);
  }

  return {
    codingScore,
    toolReliability,
    capabilities: {
      toolCalling,
      structuredOutput: true,
      streaming: true,
      vision,
      reasoning,
      parallelToolCalls: toolCalling,
      contextLength: contextLength ?? 128000,
    },
  };
}

/**
 * Identifies large or reasoning models that legitimately take longer than 60s on complex
 * multi-turn coding/tool synthesis steps so adapters don't prematurely time them out.
 */
export function isSlowOrReasoningModel(modelId: string, capabilities?: Partial<ModelCapabilities>): boolean {
  if (capabilities?.reasoning) return true;
  const id = (modelId ?? '').toLowerCase();
  if (/ultra|large|pro|opus|reason|think|r1|550b|405b|235b|120b|1t\b/i.test(id)) {
    return true;
  }
  return false;
}
