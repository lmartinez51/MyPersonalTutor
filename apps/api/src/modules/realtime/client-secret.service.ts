import type {
  RealtimeClientSecretResponse,
  RealtimeModel,
} from "@mypersonaltutor/shared";
import type { LearnerProfileRepository } from "../../database/repositories/learner-profile.repository.js";
import type { LearningPathRepository } from "../../database/repositories/learning-path.repository.js";
import {
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../plugins/error-handler.js";
import { OpenAIRealtimeClient } from "./openai-realtime.client.js";
import type { CreateRealtimeClientSecretInput } from "./schemas.js";
import {
  buildTutorInstructions,
  TUTOR_INSTRUCTIONS_VERSION,
} from "./tutor-instructions.js";
import type { RealtimeClientSecretProvider } from "./types.js";
import type {
  LearningIntelligenceService,
  TutorLearningContext,
} from "../intelligence/service.js";

export const CLIENT_SECRET_TTL_SECONDS = 600;
export const DEFAULT_TRANSCRIPTION_MODEL = "gpt-realtime-whisper";

export interface LearningContextFallbackEvent {
  learnerId: string;
  learningPathId: string;
  errorType: string;
}

export interface ClientSecretServiceDeps {
  learners: LearnerProfileRepository;
  learningPaths: LearningPathRepository;
  learningIntelligence?:
    | Pick<LearningIntelligenceService, "getTutorContextForPath">
    | undefined;
  onLearningContextFallback?:
    | ((event: LearningContextFallbackEvent) => void)
    | undefined;
  defaultModel: RealtimeModel;
  openAiApiKey?: string | undefined;
  realtimeProvider?: RealtimeClientSecretProvider | undefined;
}

/**
 * Provisions short-lived OpenAI Realtime client secrets using server-owned
 * learner profile + learning-path settings, allowlisted models, canonical
 * tutor instructions, and optional bounded learning-intelligence context.
 */
export class ClientSecretService {
  constructor(private readonly deps: ClientSecretServiceDeps) {}

  async createForLearner(
    input: CreateRealtimeClientSecretInput,
  ): Promise<RealtimeClientSecretResponse> {
    const learner = this.deps.learners.findById(input.learnerId);
    if (!learner) {
      throw new NotFoundError(
        `Learner profile ${input.learnerId} was not found`,
      );
    }

    const learningPath = this.deps.learningPaths.findByIdForLearner(
      learner.id,
      input.learningPathId,
    );
    if (!learningPath) {
      throw new NotFoundError(
        `Learning path ${input.learningPathId} was not found for learner ${learner.id}`,
      );
    }

    if (learningPath.cefrLevel === null) {
      throw new ValidationError(
        `Select and save a CEFR level for ${learningPath.targetLanguage} before starting a voice conversation`,
        [
          {
            field: "learningPathId",
            message: "Selected learning path does not have a CEFR level configured",
          },
        ],
      );
    }

    const configuredPath = {
      ...learningPath,
      cefrLevel: learningPath.cefrLevel,
    };

    const provider = this.resolveProvider();
    const selectedModel = input.model ?? this.deps.defaultModel;

    let learningContext: TutorLearningContext | null = null;
    if (this.deps.learningIntelligence) {
      try {
        learningContext = this.deps.learningIntelligence.getTutorContextForPath(
          learner.id,
          configuredPath.id,
        );
      } catch (error) {
        // Optional learning intelligence must never prevent starting a normal
        // Realtime session. Report only safe operational metadata.
        const errorType =
          error instanceof Error && error.name ? error.name : "UnknownError";
        this.deps.onLearningContextFallback?.({
          learnerId: learner.id,
          learningPathId: configuredPath.id,
          errorType,
        });
        learningContext = null;
      }
    }

    const instructions = buildTutorInstructions({
      learner,
      learningPath: configuredPath,
      scenario: input.scenario,
      learningContext,
    });

    const secret = await provider.createClientSecret({
      expires_after: {
        anchor: "created_at",
        seconds: CLIENT_SECRET_TTL_SECONDS,
      },
      session: {
        type: "realtime",
        model: selectedModel,
        instructions,
        output_modalities: ["audio"],
        audio: {
          input: {
            transcription: {
              model: DEFAULT_TRANSCRIPTION_MODEL,
            },
            turn_detection: {
              type: "semantic_vad",
            },
          },
        },
      },
    });

    return {
      clientSecret: secret.value,
      expiresAt: secret.expiresAt,
      model: selectedModel,
      session: {
        learnerId: learner.id,
        learningPathId: configuredPath.id,
        targetLanguage: configuredPath.targetLanguage,
        supportLanguage: learner.supportLanguage,
        cefrLevel: configuredPath.cefrLevel,
        correctionMode: configuredPath.correctionMode,
        scenario: input.scenario ?? null,
        transcriptionModel: DEFAULT_TRANSCRIPTION_MODEL,
        instructionsVersion: TUTOR_INSTRUCTIONS_VERSION,
        instructions,
      },
    };
  }

  private resolveProvider(): RealtimeClientSecretProvider {
    if (this.deps.realtimeProvider) {
      return this.deps.realtimeProvider;
    }
    if (!this.deps.openAiApiKey) {
      throw new ServiceUnavailableError(
        "OpenAI API key is not configured on the server",
      );
    }
    return new OpenAIRealtimeClient({ apiKey: this.deps.openAiApiKey });
  }
}
