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

Turning an account off, or removing somebody from the workspace, keeps their tasks, comments and history. Those tasks
still show the person muted with **(turned off)** or **(removed)**, and they cannot be picked for new assignments. The
dialog that removes somebody says how many open tasks they still have. Settings → Members shows that count too, beside a
turned-off person or under **Former members**. Click it to see the tasks and reassign all of them at once.
That can be undone for somebody who is turned off, but not for a former member: tasks never go back to somebody who left.

Everyone in a workspace can see all of its boards for now.
