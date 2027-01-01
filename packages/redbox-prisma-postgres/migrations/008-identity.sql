BEGIN;

CREATE TABLE redbox."user" (
  _id text COLLATE "C" PRIMARY KEY,
  "username" text COLLATE "C",
  "password" text COLLATE "C",
  "lastLogin" text COLLATE "C",
  "type" text COLLATE "C",
  "name" text COLLATE "C",
  "email" text COLLATE "C",
  "token" text COLLATE "C",
  "additionalAttributes" jsonb,
  "linkedPrimaryUserId" text COLLATE "C",
  "accountLinkState" text COLLATE "C",
  "loginDisabled" boolean,
  "displayname" text COLLATE "C",
  "cn" text COLLATE "C",
  "edupersonscopedaffiliation" text COLLATE "C",
  "edupersontargetedid" text COLLATE "C",
  "edupersonprincipalname" text COLLATE "C",
  "givenname" text COLLATE "C",
  "surname" text COLLATE "C",
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."role" (
  _id text COLLATE "C" PRIMARY KEY,
  "name" text COLLATE "C",
  "branding" text COLLATE "C",
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."userlink" (
  _id text COLLATE "C" PRIMARY KEY,
  "primaryUserId" text COLLATE "C",
  "primaryUsername" text COLLATE "C",
  "secondaryUserId" text COLLATE "C",
  "secondaryUsername" text COLLATE "C",
  "brandId" text COLLATE "C",
  "status" text COLLATE "C",
  "createdBy" text COLLATE "C",
  "notes" text COLLATE "C",
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."useraudit" (
  _id text COLLATE "C" PRIMARY KEY,
  "user" jsonb,
  "action" text COLLATE "C",
  "additionalContext" jsonb,
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."pathrule" (
  _id text COLLATE "C" PRIMARY KEY,
  "path" text COLLATE "C",
  "role" text COLLATE "C",
  "branding" text COLLATE "C",
  "can_read" boolean,
  "can_write" boolean,
  "custom" text COLLATE "C",
  "can_update" boolean,
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."workspaceapp" (
  _id text COLLATE "C" PRIMARY KEY,
  "app" text COLLATE "C",
  "user" text COLLATE "C",
  "info" jsonb,
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."role_users__user_roles" (
  _id text COLLATE "C" PRIMARY KEY,
  "user_roles" text COLLATE "C",
  "role_users" text COLLATE "C"
);

CREATE INDEX user_username_idx ON redbox."user" (username);
CREATE INDEX user_token_idx ON redbox."user" (token);
CREATE INDEX role_memberships_user_idx ON redbox.role_users__user_roles (user_roles);
CREATE INDEX role_memberships_role_idx ON redbox.role_users__user_roles (role_users);

COMMIT;
