# People, workspaces and accounts

Everything on a taskboard server happens in a **workspace**: it has its own boards, tasks, members, settings and agent
keys. Setup makes the first one. If that is all you need, you will hardly notice it.

## Two kinds of role

A person has one role on the server and one in each workspace they are in. Neither gives any rights in the other.

| Role on the server | Can |
| --- | --- |
| **Owner** | everything an admin can, also for admins, and name server admins. The first account; there is exactly one |
| **Admin** | manage member accounts, set passwords, make reset links, create workspaces, change a workspace's address |
| **Member** | change their own account |

| Role in a workspace | Can |
| --- | --- |
| **Owner** | everything an admin can, also for admins, hand the workspace over, archive it and bring it back |
| **Admin** | invite and remove members, stop members' agent keys, change the workspace's name and shared settings |
| **Member** | work on boards and tasks |

A server owner or admin sees which workspaces exist and who owns them, but never looks inside one they are not in.

## Workspaces

- **Switch** with the name at the top left, with `G` then `W`, or from the command palette. On a phone, tap the coloured
  square beside the page's title. Each browser tab can show another workspace.
- **Create** one from the same menu or in Settings → Server → Workspaces, as a server owner or admin. You can make
  somebody else its owner; then you are not in it yourself.
- **Leave** one in Settings → Account. Its owner has to hand it over first.
- **Rename** it, **hand it over** or **archive** it in Settings → General. In an archived workspace nobody can work and no
  agent key works, but nothing is lost. Only its owner can bring it back, from the workspace menu or Settings → Account.
- The **address** is the part after the server's name, as in `tasks.example.com/northstar`. When a server owner or admin
  changes it, old links lead its members to the new address. No other workspace can take the old one. Scripts that use the
  address need the new one; agent keys keep working.

Your time zone, time format and theme are the same everywhere. Your default board and agent keys belong to one workspace.

If you lose a workspace while something you typed there is not saved, taskboard shows the text so you can copy it.

## Members

Settings → Members is for the workspace's owner and admins.

- **Create invite link** works once and for 7 days, for new people and for those who have an account. It is shown only
  once and taskboard sends no email, so copy it and send it yourself. **Revoke** stops one that is still open. Only the
  owner can invite admins.
- **Add person** types in an account for somebody new. It needs a role on the server as well.
- **Remove from workspace** in a person's **…** menu ends their access and their agent keys there. Their account, tasks
  and comments stay. Whoever still has open tasks is listed under **Former members**, where you can give these to
  somebody else. The workspace keeps the name they had when they left.

[Assigning tasks](assigning.md) covers giving tasks to people.

## Accounts

Settings → Server → Accounts is for the server's owner and admins.

- **Add account** makes one, in a workspace of yours or in none yet.
- **Turn off** signs a person out right away and stops their agent keys in every workspace. Their tasks, comments and
  history stay, and turning the account on again lets them back in. Reset links an admin made stop as well.
- If somebody who is turned off owns a workspace, choose a new owner for it in Settings → Server → Workspaces. That is
  one of its active members. When none is left, only the server's owner can choose, from all accounts. Whoever gets the
  workspace sees everything in it.

## Forgotten passwords

Ask the server's owner or an admin. They choose **Create reset link** in your **…** menu under Accounts and send it to
you. It works once and for 7 days, and signs you out of your other browsers; your agent keys keep working. They can also
set a new password directly.

If nobody can sign in, use the server command in [Install and settings](install.md#accounts).
