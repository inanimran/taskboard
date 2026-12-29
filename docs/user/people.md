# People and accounts

The **People** page in Settings is for the owner and admins. It shows everyone on the server, open links, and the
actions each person can use. [Assigning tasks](assigning.md) covers giving tasks to people.

## Roles

- The **owner** is the first account. Only the owner can add admins or make someone an admin or member.
- **Admins** can add and manage members, change shared settings, and revoke member agent keys. They cannot manage
  the owner or other admins.
- **Members** use taskboard and change their own account and preferences.

Change a role from the person's **…** menu. Demoting an admin stops their open links from working.

## Add people and invite links

- **Add person** creates an account with a username, email, password and role. taskboard does not send email, so
  share the password yourself.
- **Create link** makes an invite link for a member or admin. It works once, expires after 7 days, and is shown only
  once — copy it then. Send it to the person yourself.
- Open links sit above the team list; **Revoke** stops a link before it is used.
- To create a password reset link, open a person's **…** menu and choose **Create reset link**. It works once and
  expires after 7 days. Using it signs that person out of their other browsers; their agent keys stay active.

## Turning accounts off

**Turn off** in a person's menu signs them out right away and stops their agent keys. Their tasks, comments and
history stay. Turning them back on lets them sign in again. Turning off an admin also revokes open links they created.

## Forgotten passwords

If you forgot your password, ask the owner or an admin for a reset link. They choose **Create reset link** in your
**…** menu on the People page and send it to you. An admin can also set a new password for a member directly.

If nobody can sign in, use the server command in [Install and settings](install.md#accounts).
