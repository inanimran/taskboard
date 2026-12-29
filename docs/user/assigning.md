# Assigning tasks

Each task has one person responsible for it. A subtask can have a different person from its main task. Only people
can be assigned, never agents.

Assigning appears once more than one account exists, counting turned-off accounts. With one account the whole app
stays as it is; adding a second account shows the controls everywhere at once.

## Where to assign

- **Task pane**: choose **Assignee** under Stage, or clear it to leave the task unassigned.
- **Quick add**: type `@alice` or `@me` in the title. An unknown `@word` stays in the title. `\@alice` keeps it
  literal.
- **Keyboard**: with a task focused, press `U` to pick a person or `I` to assign it to yourself (press `I` again to
  unassign).
- **Board and List**: click a List row's avatar (the `–` on an empty cell) to pick someone. On a board card the
  avatar just shows who has it; open the task and press `U` or use the task pane to change it.
- **Subtasks**: click a subtask's avatar to change it.
- **Bulk**: select rows in List and choose **Assign**.
- **Board filter**: filter by **Me**, **Unassigned** or one or more people. The filter is kept in the address, for
  example `?assignee=me,unassigned`.
- **Calendar**: filter by **Everyone**, **Mine & unassigned**, **Me**, **Unassigned** or one person. Press `O`
  to open or close the No date drawer; the shortcuts dialog (`?`) lists the calendar keys.

Changes show at once, and every change can be undone from its toast or with `Ctrl+Z` (or `Cmd+Z`).

## Home

Home shows your own tasks plus unassigned ones. Unassigned rows carry a small dashed person outline. When someone
assigns a task to you, **Assigned to you** appears above your day. Opening the task, pressing **Got it**, or using
**Clear all** clears it. There is no popup. Giving a task to somebody else removes it from your Home at once.

## Reminders and notices

A reminder goes to one person: the assignee; if they are turned off or there is no assignee, the creator; if they
are turned off too, the owner. The reminder picker says who will get it only when that is not you.

A question from an agent goes to the assignee; if they are turned off or there is no assignee, the agent's owner; if
they are turned off too, the server owner. Anyone can answer it.

Turning an account off keeps its tasks, comments and history. Those tasks still show the person muted with
**(turned off)**, and they cannot be picked for new assignments. The turn-off dialog says how many open tasks the
person still has, and the People list shows that count on a turned-off person's row. Click the count to see those
tasks and reassign all of them at once, with Undo.

Everyone can see all boards for now.
