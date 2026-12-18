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

`npm run dev:all` runs `npm run compile:all` and then `npm run dev:run`. The mount profile uses your checkout with `WEBPACK_SKIP=true`, so the shared assets must exist before the portal starts.

To run the stages separately, use these commands in order from the repository root.

```bash
npm run compile:server
npm run compile:ng
npm run webpack
npm run dev:run
```

`compile:server` installs dependencies and builds the generated clients, shared libraries, core, MCP, hooks and host. For host-only TypeScript changes after that build, use `npm run compile:host` or its compatibility alias `npm run compile:sails`. Both require installed dependencies and compiled local packages.

`compile:ng` builds the Angular applications. Webpack then writes shared JavaScript and styles to `.tmp/public`. Use `compile:all` to build everything without starting Docker Compose.

### Running the application

To access the development portal from another machine on the LAN, point a local DNS/hosts name at the VM's `192.168.20.x` address and pass the browser-facing URL at startup:

```bash
APP_URL=http://redbox-portal.local:1500 npm run dev:run
```

`APP_URL` defaults to `http://localhost:1500`. The development CSP automatically leaves out `upgrade-insecure-requests` for an HTTP `APP_URL`, so the LAN URL is not rewritten to HTTPS. Use an HTTPS `APP_URL` when the VM is behind TLS.
