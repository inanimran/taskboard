import {
  type Board,
  type BoardProperty,
  type BoardStage,
  type Ctx,
  getTask,
  type Label,
  type MentionedInRef,
  propertiesOf,
  readableTaskProperties,
  stageNamesOf,
  type Task,
  type TaskActivityEntry,
  type TaskComment,
  type TaskFile,
  type TaskMentionRef,
  type TrashItem,
} from "@taskboard/core";

export function renderBoard(
  board: Board,
  counts?: { stageCount: number; openCount: number; overdueCount: number },
) {
  return {
    id: board.id,
    name: board.name,
    key: board.key,
    description: board.description,
    starred: board.starred,
    is_default: board.isDefault,
    archived: board.archivedAt !== null,
    ...(counts
      ? { counts: { stages: counts.stageCount, open: counts.openCount, overdue: counts.overdueCount } }
      : {}),
  };
}

export function renderStage(stage: BoardStage) {
  return { id: stage.id, name: stage.name, color: stage.color };
}

export function renderLabel(label: Label) {
  return { id: label.id, name: label.name, color: label.color };
}

export function renderProperty(property: BoardProperty) {
  return {
    id: property.id,
    name: property.name,
    type: property.type,
    options: property.options.map((option) => ({
      id: option.id,
      name: option.name,
      color: option.color,
    })),
    show_in_list: property.showInList,
    position: property.position,
  };
}

const boardsOf = (tasks: Pick<Task, "boardId">[]) => tasks.map((task) => task.boardId);

/** Maps stage ids to names for every board the given tasks belong to. */
export async function stageNamesFor(ctx: Ctx, tasks: Pick<Task, "boardId">[]): Promise<Map<string, string>> {
  return await stageNamesOf(ctx, boardsOf(tasks));
}

/** Property definitions of every board the given tasks belong to. */
export async function propertyDefsFor(
  ctx: Ctx,
  tasks: Pick<Task, "boardId">[],
): Promise<Map<string, BoardProperty[]>> {
  return await propertiesOf(ctx, boardsOf(tasks));
}

export function renderMentionRef(mention: TaskMentionRef) {
  return {
    text: mention.text,
    id: mention.id,
    identifier: mention.identifier,
    title: mention.title,
    status: mention.status,
    stage_id: mention.stageId,
    board_id: mention.boardId,
    deleted: mention.deleted,
  };
}

export function renderMentionedIn(items: MentionedInRef[]) {
  return items.map((item) => ({
    task: {
      id: item.task.id,
      identifier: item.task.identifier,
      title: item.task.title,
      status: item.task.status,
      board_id: item.task.boardId,
      deleted: item.task.deleted,
    },
    kind: item.kind,
    comment_id: item.commentId,
    text: item.text,
    at: item.at,
    actor: item.actor,
    deleted: item.deleted,
  }));
}

export async function renderTask(
  ctx: Ctx,
  task: Omit<Task, "notes">,
  stages: Map<string, string>,
  propertyDefs: Map<string, BoardProperty[]>,
) {
  return {
    id: task.id,
    identifier: task.identifier,
    title: task.title,
    status: task.status,
    stage: task.stageId ? (stages.get(task.stageId) ?? task.stageId) : null,
    priority: task.priority,
    assignee: task.assignee ? task.assignee.username : null,
    due: task.dueAt,
    labels: task.labels.map((label) => label.name),
    mentions: (task.mentions ?? []).map(renderMentionRef),
    properties: await readableTaskProperties(
      ctx,
      task.boardId,
      task.properties ?? {},
      propertyDefs.get(task.boardId),
    ),
    needs_you: Boolean(task.needsYou),
    subtask_progress: { done: task.progress.done, total: task.progress.total },
    open_dependencies: task.openDependencies ?? 0,
  };
}

export async function renderTaskDetail(ctx: Ctx, task: Task, propertyDefs?: Map<string, BoardProperty[]>) {
  const defs = propertyDefs ?? (await propertyDefsFor(ctx, [task]));
  const stages = await stageNamesFor(ctx, [task]);
  const parent = task.parentTaskId ? await getTask(ctx, task.parentTaskId) : null;
  const renderDependencies = (list: NonNullable<Task["dependsOn"]>) =>
    list.map((dep) => ({
      id: dep.id,
      identifier: dep.identifier,
      title: dep.title,
      status: dep.status,
      stage: dep.stageId ? (stages.get(dep.stageId) ?? dep.stageId) : null,
    }));
  const base = await renderTask(ctx, task, stages, defs);
  return {
    ...base,
    depends_on: renderDependencies(task.dependsOn ?? []),
    required_by: renderDependencies(task.requiredBy ?? []),
    board_id: task.boardId,
    notes: task.notes,
    attachments: (task.attachments ?? []).map(({ id, file }) => ({ attachment_id: id, ...renderFile(file) })),
    assignee_id: task.assigneeId,
    ...(task.assignee?.disabled ? { assignee_disabled: true } : {}),
    parent: parent?.identifier ?? null,
    recurrence: task.recurrence,
    remind_offset: task.remindOffset,
    created_by: task.createdBy,
    created_at: task.createdAt,
    completed_at: task.completedAt,
    updated_at: task.updatedAt,
  };
}

export function renderComment(
  comment: Omit<TaskComment, "mentions" | "files"> & { mentions?: TaskComment["mentions"] },
) {
  return {
    id: comment.id,
    author: comment.authorLabel,
    body: comment.body,
    created_at: comment.createdAt,
    needs_answer: comment.needsAnswer,
    ...(comment.suggestedAnswers?.length ? { suggested_answers: comment.suggestedAnswers } : {}),
    mentions: (comment.mentions ?? []).map(renderMentionRef),
  };
}

export function renderFile(
  file: Pick<TaskFile, "id" | "name" | "contentType" | "size" | "width" | "height">,
) {
  return {
    file_id: file.id,
    name: file.name,
    type: file.contentType,
    size: file.size,
    ...(file.width ? { width: file.width, height: file.height } : {}),
  };
}

export function renderActivity(entry: TaskActivityEntry, identifiers?: Map<string, string>) {
  const task = entry.taskId ? (identifiers?.get(entry.taskId) ?? entry.taskId) : undefined;
  return {
    at: entry.at,
    actor: entry.actor,
    action: entry.action,
    ...(task ? { task } : {}),
    ...(entry.details ? { details: entry.details } : {}),
  };
}

export function renderTrashItem(item: TrashItem) {
  return {
    type: item.type,
    id: item.id,
    label: item.label,
    identifier: item.identifier,
    task_title: item.taskTitle,
    board: item.boardName,
    deleted_at: item.deletedAt,
    batch_id: item.batchId,
    can_restore: item.canRestore,
  };
}
