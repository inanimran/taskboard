# Custom properties API

Per-board definitions (`text`, `number`, `select`, `multi_select`, `date`, `checkbox`, `url`) and per-task values.
All REST paths are under `/api/v1/workspaces/:workspace` (see [The API](api.md)); `client` is `createClient(…).workspace(…)`; JSON bodies are camelCase. Types live in `@taskboard/client`
(`BoardProperty`, `PropertyOption`, `PropertyValue`, `NewPropertyInput`, `PropertyPatch`, `BoardDetail`).

A definition: `{ id, boardId, name, type, options: [{ id, name, color }], position, showInList, createdAt, updatedAt }`.
A task/response value map is keyed by property id: `properties: { [propertyId]: value }`.
Stored values: text/url/date/select are strings (select is an option id), number is a JSON number,
checkbox is boolean, multi_select is an array of unique option ids. `null` or `""` (or `[]`) clears a value.
Task inputs accept property keys by id or exact name, and select/multi_select values by option id or exact name
(comma-separated multiple option names are accepted from the CLI, not REST JSON).

## REST

### Board (includes definitions in order)
`GET /boards/:idOrKey` -> board fields plus `properties: BoardProperty[]`.
```js
const board = await client.boards.get("WEB"); // board.properties
```

### List properties
`GET /boards/:idOrKey/properties` -> `BoardProperty[]`.
```js
const properties = await client.properties.list(board.id);
```

### Create property
`POST /boards/:idOrKey/properties` `{ name, type, options?, showInList? }` -> 201 `BoardProperty`.
At most 20 per board; names unique per board ignoring case, max 60 characters. Options only for
`select`/`multi_select`, max 50; ids are generated when omitted. Type cannot change later.
```js
const area = await client.properties.create(board.id, {
  name: "Area", type: "select",
  options: [{ name: "Backend" }, { name: "Frontend" }],
});
```

### Update property
`PATCH /properties/:id` `{ name?, options?, showInList?, position? }` -> `BoardProperty`.
`options` is the full new list; existing ids (or matching option names) keep their id. Removing an
option removes it from task values (single select value removed; multi-select option dropped).
```js
await client.properties.update(area.id, {
  options: [{ id: area.options[0].id, name: "Backend" }, { name: "Ops" }],
  showInList: false,
});
```

### Reorder properties
`POST /boards/:idOrKey/properties/reorder` `{ ids }` -> `BoardProperty[]` in new order.
Must list every property of the board exactly once.
```js
await client.properties.reorder(board.id, [area.id, dueDate.id]);
```

### Delete property
`DELETE /properties/:id` -> 204; deletes the definition and all its task values.
```js
await client.properties.delete(area.id);
```

### Task create / update / read
`POST /tasks` and `PATCH /tasks/:idOrKey` accept `properties: { [idOrName]: value }`;
PATCH changes only the keys given.
```js
const task = await client.tasks.create({ title: "Ship API", boardId: board.id, properties: { Area: "Backend" } });
await client.tasks.update(task.identifier, { properties: { Area: "Frontend", Note: null } });
// task.properties is { [propertyId]: value }
```
Task and card responses always include `properties` (empty object when none). Moving a task to another
board keeps a value when the target board has a property with the same name and type (select options
matched by name) and drops the rest; bulk move undo restores the old values.

### Filter and sort by property
`GET /tasks` and `GET /boards/:id/cards` accept:
- `property=<id or name>` with `propertyOp=equals|is_empty|is_not_empty` (default `equals`) and
  `propertyValue=<string>` for equals (e.g. `Area=Backend`, `Points=5`, `Flag=true`). Multi-select equals
  matches a task containing that option.
- `sortByProperty=<id or name>` and `sortDir=asc|desc` (default `asc`); empty values sort last.

`client.tasks.list({ boardId, property: "Area", propertyOp: "equals", propertyValue: "Backend", sortByProperty: "Area" })`
and `client.boards.cards(board.id, { property: "Area", propertyOp: "is_not_empty", sortByProperty: "Area" })`.

## Events and activity

Definition changes emit SSE/change events `{ entity: "property", id, boardId, action: "created"|"updated"|"deleted"|"reordered" }`;
task value changes emit `task` events and activity `task.updated` (or `task.moved`/`task.properties_set`)
with `details.changes.properties` keyed by property name, e.g.
`{ "Area": { "from": "Backend", "to": "Frontend" } }` (option names are readable, null when cleared).

## MCP

Tools: `list_properties { board }`, `create_property { board, name, type, options?, show_in_list? }`,
`update_property { property, board?, name?, options?, show_in_list?, position? }`,
`delete_property { property, board? }`. `create_task`/`update_task` accept `properties` (same input map);
task output shows `properties` keyed by property name with option names for select/multi-select.

## CLI

```sh
taskboard add "Ship API" --board WEB --prop "Area=Backend" --prop "Priority=High"
taskboard edit WEB-1 --prop "Area=Frontend" --prop "Note="   # empty clears
taskboard show WEB-1       # prints property names and readable values
taskboard props WEB        # lists definitions: name, type, options, list flag
```
