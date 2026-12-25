### Select Node and npm

The root `.nvmrc` and `packages/sails-hook-redbox-pdfgen/.nvmrc` select Node.js 26.14.0. Use npm 11.20.0 for backend installs and lockfile maintenance. Angular uses Node.js 24.22.1 from `angular/.nvmrc`. Its build script selects that version in a subshell.

With NVM installed, run these commands from the repository root.

```bash
nvm install
nvm use
npm install --global npm@11.20.0 --ignore-scripts --no-audit
(cd angular && nvm install)
```

### Build and start a fresh checkout

Before either workflow, set a private session secret once with `export REDBOX_SESSION_SECRET="$(openssl rand -hex 32)"`. Keep that value across restarts.

`npm run dev:all` runs `npm run compile:all` and then `npm run dev:run`. The mount profile uses your checkout with `WEBPACK_SKIP=true`, so the shared assets must exist before the portal starts.

To run the stages separately, use these commands in order from the repository root.

```bash
npm run compile:server
npm run compile:ng
npm run webpack
: "${REDBOX_SESSION_SECRET:?Set the development secret first}"
npm run dev:run
```

`compile:server` installs dependencies and builds the generated clients, shared libraries, core, MCP, hooks and host. For host-only TypeScript changes after that build, use `npm run compile:host` or its compatibility alias `npm run compile:sails`. Both require installed dependencies and compiled local packages.

`compile:ng` builds the Angular applications. Webpack then writes shared JavaScript and styles to `.tmp/public`. Use `compile:all` to build everything without starting Docker Compose.

### Running the application

The supplied Compose stack binds to loopback. Use a protected tunnel or a
trusted reverse proxy for remote access. A DNS entry alone cannot expose
the loopback listener. Set the browser-facing URL before startup, for example
`APP_URL=https://redbox-portal.example.invalid npm run dev:run` behind TLS.
`REDBOX_PUBLIC_URL` takes precedence over `APP_URL`. The local default is
`http://localhost:1500`. Keep debugging and database ports private.
