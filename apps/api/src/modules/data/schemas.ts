import { DELETE_ALL_DATA_CONFIRMATION_TEXT } from "@mypersonaltutor/shared";
import { z } from "zod";

export const deleteAllLocalDataSchema = z.object({
  confirmationText: z.literal(DELETE_ALL_DATA_CONFIRMATION_TEXT, {
    error: `confirmationText must be exactly "${DELETE_ALL_DATA_CONFIRMATION_TEXT}"`,
  }),
});
