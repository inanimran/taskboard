import { ServiceError } from "@taskboard/platform/errors";
import { z } from "zod";
import {
  PROPERTY_NAME_MAX,
  PROPERTY_OPTIONS_MAX,
  PROPERTY_TYPES,
  TASK_TITLE_MAX,
  TRASH_TYPES,
} from "./constants";
import { REMIND_MAX_MINUTES } from "./recurrence";
import { isDateString } from "./time";

export const idSchema = z.string().min(1).max(64);
/** Shared colour rule for stages and settings: at most 32 characters, no NUL characters. */
export const colorSchema = z
  .string()
  .max(32)
  .refine((value) => !value.includes("\u0000"), "Text must not contain NUL characters");
const prioritySchema = z.enum(["none", "low", "normal", "high"]);
const statusSchema = z.enum(["open", "done"]);
const dateStringSchema = z.string().refine((v) => isDateString(v), {
  message: "expected a date (YYYY-MM-DD)",
});
const dateTimeStringSchema = z.iso.datetime({ offset: true });
const titleSchema = z.string().trim().max(TASK_TITLE_MAX);
/** Keeps caller keys intact (including "__proto__"), unlike z.record's plain-object rebuild. */
export const propertyMapSchema = z.unknown().refine(
  (value): value is Record<string, unknown> => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    return Object.keys(value).every((key) => key.length >= 1 && key.length <= 200);
  },
  { message: "Invalid input: expected an object mapping property names to values" },
) as unknown as z.ZodType<Record<string, unknown>>;
const propertyTypeSchema = z.enum(PROPERTY_TYPES);
const paginationShape = {
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
};

// ---------------------------------------------------------------------------
// boards and stages
// ---------------------------------------------------------------------------

export const boardCreateSchema = z
  .object({
    name: z.string().max(200).nullish(),
    description: z.string().max(2000).nullish(),
    key: z.string().min(2).max(5).optional(),
    stages: z.array(z.string().min(1).max(100)).max(50).optional(),
  })
  .strict();

export const boardUpdateSchema = z
  .object({
    name: z.string().max(200).nullish(),
    description: z.string().max(2000).nullish(),
    key: z.string().min(2).max(5).nullish(),
    starred: z.boolean().optional(),
  })
  .strict();

export const boardReorderSchema = z.object({ ids: z.array(idSchema).min(1).max(5000) }).strict();

export const boardStarSchema = z.object({ starred: z.boolean() }).strict();

export const boardListQuerySchema = z.object({ includeArchived: z.stringbool().optional() }).strict();

export const stageCreateSchema = z
  .object({
    name: z.string().min(1).max(100),
    color: colorSchema.nullish(),
    position: z.number().int().optional(),
  })
  .strict();

export const stageUpdateSchema = z
  .object({
    name: z.string().max(100).nullish(),
    color: colorSchema.nullish(),
  })
  .strict();

export const stageReorderSchema = z.object({ ids: z.array(idSchema).min(1).max(500) }).strict();

export const stageDeleteSchema = z.object({ moveTo: idSchema.nullish() }).strict();

// ---------------------------------------------------------------------------
// labels
// ---------------------------------------------------------------------------

export const labelCreateSchema = z
  .object({
    name: z.string().min(1).max(100),
    color: z.string().max(32).nullish(),
  })
  .strict();

export const labelUpdateSchema = z
  .object({
    name: z.string().max(100).nullish(),
    color: z.string().max(32).nullish(),
  })
  .strict();

export const setTaskLabelsSchema = z.object({ labelIds: z.array(idSchema).max(200) }).strict();

// ---------------------------------------------------------------------------
// custom properties
// ---------------------------------------------------------------------------

export const propertyOptionInputSchema = z
  .object({
    id: idSchema.optional(),
    name: z.string().trim().min(1).max(100),
    color: z.string().max(32).nullish(),
  })
  .strict();

export const propertyCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(PROPERTY_NAME_MAX),
    type: propertyTypeSchema,
    options: z.array(propertyOptionInputSchema).max(PROPERTY_OPTIONS_MAX).optional(),
    showInList: z.boolean().optional(),
  })
  .strict();

export const propertyUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(PROPERTY_NAME_MAX).optional(),
    options: z.array(propertyOptionInputSchema).max(PROPERTY_OPTIONS_MAX).optional(),
    showInList: z.boolean().optional(),
    position: z.number().int().optional(),
  })
  .strict();

export const propertyReorderSchema = z.object({ ids: z.array(idSchema).min(1).max(200) }).strict();

// ---------------------------------------------------------------------------
// tasks
// ---------------------------------------------------------------------------

export const taskCreateSchema = z
  .object({
    title: titleSchema.nullish(),
    notes: z.string().max(200_000).nullish(),
    boardId: idSchema.nullish(),
    stageId: idSchema.nullish(),
    status: statusSchema.optional(),
    priority: prioritySchema.optional(),
    dueAt: z.string().max(64).nullish(),
    remindOffset: z.number().int().min(0).max(REMIND_MAX_MINUTES).nullish(),
    recurrence: z.string().max(100).nullish(),
    parentTaskId: idSchema.nullish(),
    assigneeId: idSchema.nullish(),
    position: z.number().int().optional(),
    labelIds: z.array(idSchema).max(200).optional(),
    properties: propertyMapSchema.optional(),
    dependsOn: z.array(idSchema).max(200).optional(),
  })
  .strict();

const taskPatchExpectedSchema = z
  .object({
    title: z.string().max(TASK_TITLE_MAX).nullish(),
    notes: z.string().max(200_000).nullish(),
    priority: prioritySchema.optional(),
    dueAt: z.string().max(64).nullish(),
    remindOffset: z.number().int().min(0).max(REMIND_MAX_MINUTES).nullish(),
    recurrence: z.string().max(100).nullish(),
    boardId: idSchema.optional(),
    stageId: idSchema.nullish(),
    assigneeId: idSchema.nullish(),
    labelIds: z.array(idSchema).max(200).optional(),
  })
  .strict();

export const taskPatchSchema = z
  .object({
    title: titleSchema.nullish(),
    notes: z.string().max(200_000).nullish(),
    priority: prioritySchema.optional(),
    dueAt: z.string().max(64).nullish(),
    remindOffset: z.number().int().min(0).max(REMIND_MAX_MINUTES).nullish(),
    recurrence: z.string().max(100).nullish(),
    parentTaskId: idSchema.nullish(),
    boardId: idSchema.optional(),
    stageId: idSchema.nullish(),
    assigneeId: idSchema.nullish(),
    position: z.number().int().optional(),
    labelIds: z.array(idSchema).max(200).optional(),
    addLabelIds: z.array(idSchema).max(200).optional(),
    removeLabelIds: z.array(idSchema).max(200).optional(),
    properties: propertyMapSchema.optional(),
    dependsOn: z.array(idSchema).max(200).optional(),
    addDependsOn: z.array(idSchema).max(200).optional(),
    removeDependsOn: z.array(idSchema).max(200).optional(),
    expected: taskPatchExpectedSchema.optional(),
    undo: z.object({ assigneeId: idSchema.nullable() }).strict().optional(),
  })
  .strict();

export const taskMoveSchema = z
  .object({
    parentTaskId: idSchema.nullish(),
    boardId: idSchema.nullish(),
    stageId: idSchema.nullish(),
    position: z.number().int().optional(),
    beforeId: idSchema.nullish(),
    afterId: idSchema.nullish(),
  })
  .strict();

export const taskReorderSchema = z
  .object({
    ids: z.array(idSchema).min(1).max(5000),
    parentTaskId: idSchema.nullish(),
    stageId: idSchema.nullish(),
  })
  .strict();

export const taskCompleteSchema = z
  .object({
    cascade: z.boolean().optional(),
    at: dateTimeStringSchema.optional(),
  })
  .strict();

export const taskReopenSchema = z
  .object({
    ids: z.array(idSchema).max(5000).optional(),
    undoCompletion: z.boolean().optional(),
  })
  .strict();

export const taskQuerySchema = z
  .object({
    boardId: idSchema.optional(),
    stageId: idSchema.optional(),
    status: z.enum(["open", "done", "all"]).optional(),
    priority: prioritySchema.optional(),
    labelId: idSchema.optional(),
    assigneeId: z.union([idSchema, z.array(idSchema)]).optional(),
    dueFrom: dateStringSchema.optional(),
    dueTo: dateStringSchema.optional(),
    noDate: z.union([z.boolean(), z.stringbool()]).optional(),
    parentTaskId: idSchema.nullish(),
    q: z.string().max(200).optional(),
    property: z.string().min(1).max(100).optional(),
    propertyOp: z.enum(["equals", "is_empty", "is_not_empty"]).optional(),
    propertyValue: z.string().max(2000).optional(),
    sortByProperty: z.string().min(1).max(100).optional(),
    sortDir: z.enum(["asc", "desc"]).optional(),
    waiting: z.union([z.boolean(), z.stringbool()]).optional(),
    needsYou: z.union([z.boolean(), z.stringbool()]).optional(),
    answered: z.union([z.boolean(), z.stringbool()]).optional(),
    ...paginationShape,
  })
  .strict();

export const boardCardsQuerySchema = z
  .object({
    status: z.enum(["open", "done", "all"]).optional(),
    includeSubtasks: z.stringbool().optional(),
    q: z.string().max(200).optional(),
    priority: prioritySchema.optional(),
    labelId: z.union([idSchema, z.array(idSchema)]).optional(),
    assigneeId: z.union([idSchema, z.array(idSchema)]).optional(),
    dueFrom: dateStringSchema.optional(),
    dueTo: dateStringSchema.optional(),
    property: z.string().min(1).max(100).optional(),
    propertyOp: z.enum(["equals", "is_empty", "is_not_empty"]).optional(),
    propertyValue: z.string().max(2000).optional(),
    sortByProperty: z.string().min(1).max(100).optional(),
    sortDir: z.enum(["asc", "desc"]).optional(),
    waiting: z.union([z.boolean(), z.stringbool()]).optional(),
    needsYou: z.union([z.boolean(), z.stringbool()]).optional(),
    answered: z.union([z.boolean(), z.stringbool()]).optional(),
    limit: z.coerce.number().int().min(1).max(500).optional(),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

export const tokenListQuerySchema = z
  .object({ includeRevoked: z.stringbool().optional(), all: z.stringbool().optional() })
  .strict();

// ---------------------------------------------------------------------------
// bulk
// ---------------------------------------------------------------------------

const bulkPatchShape = {
  complete: z.boolean().optional(),
  reopen: z.boolean().optional(),
  stageId: idSchema.nullish(),
  boardId: idSchema.optional(),
  assigneeId: idSchema.nullish(),
  dueAt: z.string().max(64).nullish(),
  remindOffset: z.number().int().min(0).max(REMIND_MAX_MINUTES).nullish(),
  recurrence: z.string().max(100).nullish(),
  priority: prioritySchema.optional(),
  addLabelIds: z.array(idSchema).max(200).optional(),
  removeLabelIds: z.array(idSchema).max(200).optional(),
  dependsOn: z.array(idSchema).max(200).optional(),
  addDependsOn: z.array(idSchema).max(200).optional(),
  removeDependsOn: z.array(idSchema).max(200).optional(),
  delete: z.boolean().optional(),
};

export const bulkUpdateSchema = z
  .object({
    ids: z.array(idSchema).min(1).max(5000),
    ...bulkPatchShape,
    dryRun: z.boolean().optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// comments, activity, home, calendar, trash
// ---------------------------------------------------------------------------

export const paginationSchema = z.object(paginationShape).strict();

const SUGGESTED_ANSWERS_MAX = 4;
const SUGGESTED_ANSWER_MAX = 80;
const LINE_BREAK = /[\r\n\u2028\u2029]/;
const SUGGESTED_ANSWER_MESSAGE = "suggestedAnswers: each answer must be 1 to 80 characters on one line";

const suggestedAnswerSchema = z
  .string()
  .trim()
  .min(1, SUGGESTED_ANSWER_MESSAGE)
  .max(SUGGESTED_ANSWER_MAX, SUGGESTED_ANSWER_MESSAGE)
  .refine((value) => !LINE_BREAK.test(value), SUGGESTED_ANSWER_MESSAGE);

export const suggestedAnswersSchema = z
  .array(suggestedAnswerSchema)
  .min(1, "suggestedAnswers: add 1 to 4 answers")
  .max(SUGGESTED_ANSWERS_MAX, "suggestedAnswers: add up to 4 answers")
  .refine((items) => new Set(items).size === items.length, "suggestedAnswers: remove duplicate answers");

/** Trims and checks suggested answers for the service layer; null when there are none. */
export function normalizeSuggestedAnswers(raw: unknown): string[] | null {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw)) {
    throw new ServiceError("invalid", "suggestedAnswers: expected a list of 1 to 4 answers");
  }
  if (raw.length < 1 || raw.length > SUGGESTED_ANSWERS_MAX) {
    throw new ServiceError("invalid", "suggestedAnswers: add 1 to 4 answers");
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      throw new ServiceError("invalid", SUGGESTED_ANSWER_MESSAGE);
    }
    const text = item.trim();
    if (!text || text.length > SUGGESTED_ANSWER_MAX || LINE_BREAK.test(text)) {
      throw new ServiceError("invalid", SUGGESTED_ANSWER_MESSAGE);
    }
    if (out.includes(text)) {
      throw new ServiceError("invalid", "suggestedAnswers: remove duplicate answers");
    }
    out.push(text);
  }
  return out;
}

export const commentCreateSchema = z
  .object({
    body: z.string().trim().min(1).max(20_000),
    needsAnswer: z.boolean().optional(),
    suggestedAnswers: suggestedAnswersSchema.optional().nullable(),
  })
  .strict();

export const reminderConfirmSchema = z.object({ ids: z.array(idSchema).min(1).max(500) }).strict();

export const assignmentSeenSchema = z.object({ ids: z.array(idSchema).min(1).max(500) }).strict();

const commentUpdateExpectedSchema = z.object({ body: z.string().max(20_000) }).strict();

export const commentUpdateSchema = z
  .object({
    body: z.string().trim().min(1).max(20_000),
    expected: commentUpdateExpectedSchema.optional(),
  })
  .strict();

export type CommentUpdateInput = z.infer<typeof commentUpdateSchema>;

export const activityQuerySchema = z
  .object({
    taskId: idSchema.optional(),
    boardId: idSchema.optional(),
    ...paginationShape,
  })
  .strict();

export const activityFeedQuerySchema = z
  .object({
    boardId: idSchema.optional(),
    actor: z.enum(["all", "everyone", "agents", "owner", "me"]).default("all"),
    cursor: z.string().min(1).max(500).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  })
  .strict();

export const homeQuerySchema = z.object({ asOf: dateTimeStringSchema.optional() }).strict();

export const agentSeenSchema = z
  .object({
    at: z.string().min(1).max(64).optional(),
    seenAt: z.string().min(1).max(64).optional(),
    eventId: idSchema.optional(),
  })
  .strict()
  .refine((value) => Boolean(value.eventId || value.at || value.seenAt), {
    message: "Pass at (ISO time) or eventId",
  });

export const calendarQuerySchema = z
  .object({
    from: dateStringSchema,
    to: dateStringSchema,
    assigneeId: z.union([idSchema, z.array(idSchema)]).optional(),
  })
  .strict();

export const moveTaskToDaySchema = z.object({ day: dateStringSchema }).strict();

export const fileAttachSchema = z.object({ fileId: z.string().min(1).max(100) }).strict();

export const trashQuerySchema = z
  .object({
    type: z.enum(TRASH_TYPES).optional(),
    ...paginationShape,
  })
  .strict();
