import {
  LEARNING_OBSERVATION_KINDS,
  LEARNING_OBSERVATION_STATUSES,
} from "@mypersonaltutor/shared";
import { z } from "zod";

export const observationKindSchema = z.enum(LEARNING_OBSERVATION_KINDS);

export const observationKindFilterSchema = z.enum([
  ...LEARNING_OBSERVATION_KINDS,
  "all",
]);

export const observationStatusSchema = z.enum(LEARNING_OBSERVATION_STATUSES);

export const observationStatusFilterSchema = z.enum([
  ...LEARNING_OBSERVATION_STATUSES,
  "all",
]);

export const observationCollectionParamsSchema = z.object({
  learnerId: z.uuid(),
  pathId: z.uuid(),
});

export const observationItemParamsSchema = z.object({
  learnerId: z.uuid(),
  pathId: z.uuid(),
  observationId: z.uuid(),
});

export const listObservationsQuerySchema = z.object({
  status: observationStatusFilterSchema.default("active"),
  kind: observationKindFilterSchema.default("all"),
  q: z.string().trim().max(200).optional(),
});

const observationTitleSchema = z
  .string()
  .transform((value) => value.normalize("NFC").trim())
  .refine((value) => value.length >= 1, {
    message: "Title is required and cannot be empty",
  })
  .refine((value) => value.length <= 120, {
    message: "Title must be at most 120 characters",
  });

const observationDescriptionSchema = z
  .string()
  .transform((value) => value.normalize("NFC").trim())
  .refine((value) => value.length >= 1, {
    message: "Description is required and cannot be empty",
  })
  .refine((value) => value.length <= 2000, {
    message: "Description must be at most 2000 characters",
  });

export const updateObservationSchema = z
  .object({
    title: observationTitleSchema.optional(),
    description: observationDescriptionSchema.optional(),
    status: observationStatusSchema.optional(),
  })
  .refine(
    (payload) => Object.values(payload).some((value) => value !== undefined),
    { message: "At least one field must be provided for update" },
  );
